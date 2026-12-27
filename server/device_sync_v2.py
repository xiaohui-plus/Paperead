"""Paperead v2 opaque, authenticated mailbox. Same protocol on LAN and HTTPS relay.

No access to sidecar APIs or user files. Only encrypted envelopes/chunks, device
verifiers and routing information. SQLite provides atomic idempotence/quotas.
"""
import argparse
import base64
import os
import contextlib
import hashlib
import hmac
import json
import re
import sqlite3
import shutil
import socket
import threading
import time
from collections import defaultdict, deque
from http.server import BaseHTTPRequestHandler, HTTPServer
try:
    from http.server import ThreadingHTTPServer
except ImportError: # Existing production host runs Python 3.6.
    from socketserver import ThreadingMixIn
    class ThreadingHTTPServer(ThreadingMixIn,HTTPServer):
        daemon_threads=True
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ID = re.compile(r"^[a-zA-Z0-9_-]{16,80}$")
HEX = re.compile(r"^[a-f0-9]{64}$")
MAX_EVENT = 256 * 1024
MAX_BATCH = 768 * 1024
MAX_CHUNK = 4 * 1024 * 1024 + 64
TTL = 86400
MAX_DEVICES = 12

class SyncError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message

def require(condition, status=400, message="invalid_request"):
    if not condition:
        raise SyncError(status, message)

def valid_id(v):
    return isinstance(v, str) and bool(ID.fullmatch(v))

def valid_hex(v):
    return isinstance(v, str) and bool(HEX.fullmatch(v))

def digest(data):
    return hashlib.sha256(data).hexdigest()

def proof(verifier, method, path, group, actor, timestamp, nonce, body):
    message = "\n".join((method, path, group, actor, timestamp, nonce, digest(body))).encode()
    return hmac.new(bytes.fromhex(verifier), message, hashlib.sha256).hexdigest()

class Relay:
    def __init__(self, root, *, lan=False, cache_limit=2*1024**3, group_limit=200*1024**2,
                 meta_limit=512*1024**2, group_meta_limit=8*1024**2, max_groups=5000):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.db_path = self.root / "relay.sqlite"
        self.lan, self.cache_limit, self.group_limit = lan, cache_limit, group_limit
        self.meta_limit, self.group_meta_limit, self.max_groups = meta_limit, group_meta_limit, max_groups
        self._rate_lock = threading.Lock()
        self._rate = defaultdict(deque)
        self._last_cleanup = 0
        with self.connect() as c:
            c.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS groups(id TEXT PRIMARY KEY, created INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS devices(g TEXT, id TEXT, verifier TEXT NOT NULL,
              admin INTEGER NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY(g,id));
            CREATE TABLE IF NOT EXISTS invites(g TEXT,id TEXT,verifier TEXT,expires INTEGER,used INTEGER DEFAULT 0,
              PRIMARY KEY(g,id));
            CREATE TABLE IF NOT EXISTS nonces(g TEXT,actor TEXT,nonce TEXT,expires INTEGER,PRIMARY KEY(g,actor,nonce));
            CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,g TEXT, id TEXT, tag TEXT,
              clock INTEGER, actor TEXT, envelope TEXT, bytes INTEGER,expires INTEGER,UNIQUE(g,id));
            CREATE INDEX IF NOT EXISTS events_group_seq ON events(g,seq);
            CREATE INDEX IF NOT EXISTS events_group_tag ON events(g,tag,clock,actor);
            CREATE TABLE IF NOT EXISTS chunks(g TEXT, transfer TEXT, part INTEGER, sender TEXT,target TEXT,
              data BLOB, bytes INTEGER, expires INTEGER, ack INTEGER DEFAULT 0,PRIMARY KEY(g,transfer,part));
            CREATE INDEX IF NOT EXISTS chunks_expiry ON chunks(expires);
            """)
    @contextlib.contextmanager
    def connect(self):
        c=sqlite3.connect(str(self.db_path),timeout=10,isolation_level=None)
        c.row_factory=sqlite3.Row
        try:
            c.execute("PRAGMA busy_timeout=10000")
            c.execute("PRAGMA wal_autocheckpoint=256")
            # Hard DB page bound in addition to logical quotas, reusable freed pages.
            c.execute("PRAGMA max_page_count="+str((self.cache_limit+self.meta_limit+128*1024**2)//4096))
            yield c
        finally: c.close()

    @contextlib.contextmanager
    def transaction(self):
        with self.connect() as c:
            c.execute("BEGIN IMMEDIATE")
            try: yield c; c.execute("COMMIT")
            except BaseException: c.execute("ROLLBACK"); raise

    def rate(self, ip, kind, cap, period):
        now=time.monotonic()
        with self._rate_lock:
            for k,q in list(self._rate.items()):
                if not q or q[-1]<now-3600: self._rate.pop(k,None)
            require(len(self._rate)<10000 or (ip,kind) in self._rate,429,"rate_limited")
            q=self._rate[(ip,kind)]
            while q and q[0]<now-period: q.popleft()
            require(len(q)<cap,429,"rate_limited")
            q.append(now)

    def _compact(self,c,g):
        # A new device still receives the most recent encrypted state for each opaque tag.
        # Only remove superseded entries acknowledged by every active device.
        cursor=c.execute("SELECT min(cursor) FROM devices WHERE g=? AND revoked=0",(g,)).fetchone()[0]
        if cursor:
            c.execute("""DELETE FROM events WHERE events.g=? AND events.expires=0 AND events.seq<=?
            AND EXISTS(SELECT 1 FROM events n WHERE n.g=events.g AND n.tag=events.tag AND n.expires=0
              AND (n.clock>events.clock OR (n.clock=events.clock AND n.actor>events.actor)))""",(g,cursor))

    def cleanup(self,c,now):
        # Reclaim expired ciphertext even when clients abandon a transfer.
        if now-self._last_cleanup<20: return
        self._last_cleanup=now
        c.execute("DELETE FROM nonces WHERE expires<?",(now,))
        c.execute("DELETE FROM invites WHERE expires<?",(now-3600,))
        c.execute("DELETE FROM chunks WHERE expires<?",(now,))
        c.execute("DELETE FROM events WHERE expires>0 AND expires<?",(now,))

    def auth(self,c,method,path,headers,body,join=False):
        g=headers.get("X-Sync-Group",""); actor=headers.get("X-Sync-Device","")
        ts=headers.get("X-Sync-Time",""); nonce=headers.get("X-Sync-Nonce",""); signature=headers.get("X-Sync-Proof","")
        require(valid_id(g) and valid_id(actor) and valid_id(nonce) and valid_hex(signature) and ts.isdigit() and len(ts)<12,401,"authentication_required")
        now=int(time.time())
        require(abs(now-int(ts))<=180,401,"clock_skew")
        if join:
            row=c.execute("SELECT verifier,expires,used FROM invites WHERE g=? AND id=?",(g,actor)).fetchone()
            require(row and row["expires"]>=now and not row["used"],401,"invitation_expired")
        else:
            row=c.execute("SELECT verifier,admin,revoked FROM devices WHERE g=? AND id=?",(g,actor)).fetchone()
            require(row and not row["revoked"],401,"device_not_authorized")
        require(hmac.compare_digest(proof(row["verifier"],method,path,g,actor,ts,nonce,body),signature),401,"authentication_failed")
        try:c.execute("INSERT INTO nonces VALUES(?,?,?,?)",(g,actor,nonce,now+360))
        except sqlite3.IntegrityError:raise SyncError(409,"replayed_request")
        self.cleanup(c,now)
        return g,actor,row

    def request(self, method, path, headers, body, ip):
        url=urlsplit(path); route=url.path.rstrip("/") or "/"; q=parse_qs(url.query)
        if method=="GET" and route=="/health": return 200,{"ok":True,"protocol":2},None
        require(len(body)<=MAX_CHUNK,413,"request_too_large")
        self.rate(ip,"request",3000,60)
        try:
            data=json.loads(body) if body and not route.startswith("/chunks/") else {}
            require(isinstance(data,dict))
        except (ValueError,UnicodeError): raise SyncError(400,"invalid_json")
        now=int(time.time())
        with self.transaction() as c:
            if method=="POST" and route=="/groups":
                require(not self.lan or ip in ("127.0.0.1","::1"),403,"local_registration_only")
                g,actor,v=data.get("group"),data.get("device"),data.get("verifier")
                require(valid_id(g) and valid_id(actor) and valid_hex(v))
                existing=c.execute("SELECT verifier,admin,revoked FROM devices WHERE g=? AND id=?",(g,actor)).fetchone()
                if existing:
                    require(existing["admin"] and not existing["revoked"] and hmac.compare_digest(existing["verifier"],v),409,"group_exists")
                    return 200,{"ok":True},None
                self.rate(ip,"registration",12,3600)
                require(not c.execute("SELECT 1 FROM groups WHERE id=?",(g,)).fetchone(),409,"group_exists")
                require(c.execute("SELECT count(*) FROM groups").fetchone()[0]<self.max_groups,429,"service_capacity")
                c.execute("INSERT INTO groups VALUES(?,?)",(g,now))
                c.execute("INSERT INTO devices(g,id,verifier,admin) VALUES(?,?,?,1)",(g,actor,v))
                return 201,{"ok":True},None
            if route=="/join" and method=="POST":
                g,invite,authorization=self.auth(c,method,path,headers,body,join=True)
                actor=data.get("device");require(valid_id(actor))
                v=hmac.new(bytes.fromhex(authorization["verifier"]),("device:"+actor).encode(),hashlib.sha256).hexdigest()
                require(c.execute("SELECT count(*) FROM devices WHERE g=? AND revoked=0",(g,)).fetchone()[0]<MAX_DEVICES,409,"device_limit")
                prior=c.execute("SELECT verifier,revoked FROM devices WHERE g=? AND id=?",(g,actor)).fetchone()
                require(prior is None or (not prior["revoked"] and hmac.compare_digest(prior["verifier"],v)),409,"device_exists")
                c.execute("INSERT OR IGNORE INTO devices(g,id,verifier,admin) VALUES(?,?,?,0)",(g,actor,v))
                c.execute("UPDATE invites SET used=1 WHERE g=? AND id=?",(g,invite))
                return 200,{"ok":True},None
            g,actor,who=self.auth(c,method,path,headers,body)
            if route=="/ice" and method=="GET":
                # Device-authenticated short-lived credentials only. Secrets stay in
                # the root-owned service environment; never persist them in git or clients.
                self.rate(g+":"+actor,"ice",12,60)
                expires=now+600
                servers=[]
                def urls(env,schemes):
                    values=[]
                    for value in os.environ.get(env,"").split(","):
                        value=value.strip()
                        if re.fullmatch(r"(?:%s):[a-zA-Z0-9.-]+:[0-9]{1,5}(?:\?transport=(?:udp|tcp))?" % "|".join(schemes), value):
                            values.append(value)
                    return values[:4]
                if not self.lan:
                    stun=urls("PAPEREAD_SYNC_STUN_URLS",["stun","stuns"])
                    turn=urls("PAPEREAD_SYNC_TURN_URLS",["turn","turns"])
                    key=os.environ.get("PAPEREAD_SYNC_TURN_SECRET","")
                    if stun:servers.append({"urls":stun})
                    if turn and len(key)>=32:
                        alias=hmac.new(key.encode(),(g+":"+actor).encode(),hashlib.sha256).hexdigest()[:24]
                        username=str(expires)+":"+alias
                        credential=base64.b64encode(hmac.new(key.encode(),username.encode(),hashlib.sha1).digest()).decode("ascii")
                        servers.append({"urls":turn,"username":username,"credential":credential})
                return 200,{"iceServers":servers,"expiresAt":expires*1000},None
            if route=="/group" and method=="DELETE":
                require(who["admin"],403,"admin_required")
                for table in ("chunks","events","nonces","invites","devices"):
                    c.execute("DELETE FROM "+table+" WHERE g=?",(g,))
                c.execute("DELETE FROM groups WHERE id=?",(g,))
                return 200,{"ok":True},None
            if route=="/invite" and method=="POST":
                require(who["admin"],403,"admin_required")
                i,v=data.get("id"),data.get("verifier")
                require(valid_id(i) and valid_hex(v))
                require(c.execute("SELECT count(*) FROM invites WHERE g=? AND expires>? AND used=0",(g,now)).fetchone()[0]<8,429,"invite_limit")
                c.execute("INSERT OR IGNORE INTO invites VALUES(?,?,?,?,0)",(g,i,v,now+300))
                return 200,{"ok":True},None
            if route=="/devices" and method=="GET":
                require(who["admin"],403,"admin_required")
                rows=c.execute("SELECT id,verifier,revoked FROM devices WHERE g=? AND admin=0",(g,)).fetchall()
                return 200,{"devices":[dict(r) for r in rows]},None
            if route=="/devices" and method=="POST":
                require(who["admin"],403,"admin_required")
                i,v=data.get("id"),data.get("verifier")
                require(valid_id(i) and valid_hex(v) and i!=actor)
                row=c.execute("SELECT verifier,revoked,admin FROM devices WHERE g=? AND id=?",(g,i)).fetchone()
                if row:
                    require(not row["admin"] and hmac.compare_digest(row["verifier"],v),409,"device_exists")
                    if data.get("revoked"):c.execute("UPDATE devices SET revoked=1 WHERE g=? AND id=?",(g,i))
                else:
                    require(c.execute("SELECT count(*) FROM devices WHERE g=? AND revoked=0",(g,)).fetchone()[0]<MAX_DEVICES,409,"device_limit")
                    c.execute("INSERT INTO devices(g,id,verifier,admin,revoked) VALUES(?,?,?,0,?)",(g,i,v,int(bool(data.get("revoked")))))
                return 200,{"ok":True},None
            if route=="/events" and method=="POST":
                events=data.get("events")
                require(isinstance(events,list) and 0<len(events)<=64 and len(body)<=MAX_BATCH)
                total=c.execute("SELECT coalesce(sum(bytes),0) FROM events").fetchone()[0]
                group_size=c.execute("SELECT coalesce(sum(bytes),0) FROM events WHERE g=?",(g,)).fetchone()[0]
                accepted=[]
                for e in events:
                    require(isinstance(e,dict))
                    id,tag,clock,author,envelope=e.get("id"),e.get("tag"),e.get("clock"),e.get("actor"),e.get("cipher")
                    require(valid_id(id) and valid_hex(tag) and isinstance(clock,int) and 0<=clock<2**53 and valid_id(author) and isinstance(envelope,str) and 24<len(envelope)<=MAX_EVENT)
                    prior=c.execute("SELECT envelope FROM events WHERE g=? AND id=?",(g,id)).fetchone()
                    if prior:
                        require(prior["envelope"]==envelope,409,"operation_conflict");accepted.append(id);continue
                    require(author==actor or who["admin"],403,"actor_mismatch")
                    size=len(envelope.encode("ascii",errors="strict"))
                    require(group_size+size<=self.group_meta_limit and total+size<=self.meta_limit,507,"metadata_quota")
                    expiry=now+TTL if e.get("ephemeral") else 0
                    c.execute("INSERT INTO events(g,id,tag,clock,actor,envelope,bytes,expires) VALUES(?,?,?,?,?,?,?,?)",(g,id,tag,clock,author,envelope,size,expiry))
                    group_size+=size;total+=size;accepted.append(id)
                self._compact(c,g)
                return 200,{"accepted":accepted},None
            if route=="/events" and method=="GET":
                try:after=max(0,int(q.get("after",["0"])[0]))
                except ValueError:raise SyncError(400,"invalid_cursor")
                rows=c.execute("SELECT seq,id,tag,clock,actor,envelope,expires FROM events WHERE g=? AND seq>? ORDER BY seq LIMIT 64",(g,after)).fetchall()
                result=[];used=0
                for r in rows:
                    used+=len(r["envelope"])
                    if result and used>MAX_BATCH:break
                    result.append(dict(seq=r["seq"],id=r["id"],tag=r["tag"],clock=r["clock"],actor=r["actor"],cipher=r["envelope"],ephemeral=bool(r["expires"])))
                return 200,{"events":result,"cursor":result[-1]["seq"] if result else after},None
            if route=="/ack" and method=="POST":
                cursor=data.get("cursor");require(isinstance(cursor,int) and 0<=cursor<2**53)
                max_seq=c.execute("SELECT coalesce(max(seq),0) FROM events WHERE g=?",(g,)).fetchone()[0]
                # Gaps are normal after compaction; an already acknowledged cursor stays valid.
                c.execute("UPDATE devices SET cursor=max(cursor,?) WHERE g=? AND id=?",(min(cursor,max_seq),g,actor))
                self._compact(c,g)
                return 200,{"ok":True},None
            if route.startswith("/chunks/"):
                parts=route.split("/")
                require(len(parts)==5 and valid_id(parts[2]) and valid_id(parts[3]) and parts[4].isdigit())
                target,transfer,part=parts[2],parts[3],int(parts[4]);require(0<=part<10000)
                row=c.execute("SELECT * FROM chunks WHERE g=? AND transfer=? AND part=?",(g,transfer,part)).fetchone()
                if method=="PUT":
                    require(target!=actor and 16<len(body)<=MAX_CHUNK)
                    require(c.execute("SELECT 1 FROM devices WHERE g=? AND id=? AND revoked=0",(g,target)).fetchone(),404,"unknown_target")
                    if row:
                        require(row["sender"]==actor and row["target"]==target,403,"transfer_conflict")
                        return 200,{"ok":True,"ack":bool(row["ack"])},None
                    group_size=c.execute("SELECT coalesce(sum(bytes),0) FROM chunks WHERE g=?",(g,)).fetchone()[0]
                    total=c.execute("SELECT coalesce(sum(bytes),0) FROM chunks").fetchone()[0]
                    require(group_size+len(body)<=self.group_limit and total+len(body)<=self.cache_limit and shutil.disk_usage(str(self.root)).free>=max((256 if self.lan else 8192)*1024**2,len(body)*4),507,"temporary_quota")
                    c.execute("INSERT INTO chunks VALUES(?,?,?,?,?,?,?,?,0)",(g,transfer,part,actor,target,body,len(body),now+TTL))
                    return 201,{"ok":True,"ack":False},None
                require(actor==target,403,"receiver_only")
                require(row and row["target"]==target and not row["ack"],404,"chunk_pending")
                if method=="GET":return 200,None,bytes(row["data"])
                if method=="DELETE":
                    c.execute("UPDATE chunks SET data=NULL,bytes=0,ack=1,expires=? WHERE g=? AND transfer=? AND part=?",(now+TTL,g,transfer,part))
                    return 200,{"ok":True},None
            raise SyncError(404,"not_found")

class RelayServer(ThreadingHTTPServer):
    daemon_threads=True
    allow_reuse_address=True
    def __init__(self,address,relay):
        self.relay=relay
        self._slots=threading.BoundedSemaphore(16)
        super().__init__(address,Handler)
        self._cleanup_stop=threading.Event()
        threading.Thread(target=self._reap,name="sync-relay-cleanup",daemon=True).start()
    def _reap(self):
        while not self._cleanup_stop.wait(30):
            try:
                with self.relay.transaction() as c:self.relay.cleanup(c,int(time.time()))
            except sqlite3.Error:pass
    def server_close(self):
        self._cleanup_stop.set()
        super().server_close()
    def process_request(self,request,client_address):
        if not self._slots.acquire(blocking=False):
            request.close();return
        try:super().process_request(request,client_address)
        except BaseException:self._slots.release();raise
    def process_request_thread(self,request,client_address):
        try:super().process_request_thread(request,client_address)
        finally:self._slots.release()

class Handler(BaseHTTPRequestHandler):
    protocol_version="HTTP/1.0"
    def setup(self):
        super().setup();self.connection.settimeout(25)
    def log_message(self,*_):pass
    def send_result(self,status,data,binary=None):
        content=binary if binary is not None else json.dumps(data,separators=(",",":")).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/octet-stream" if binary is not None else "application/json")
        self.send_header("Content-Length",str(len(content)))
        self.send_header("Cache-Control","no-store")
        self.send_header("Access-Control-Allow-Origin","*")
        self.send_header("Access-Control-Allow-Headers","Content-Type,X-Sync-Group,X-Sync-Device,X-Sync-Time,X-Sync-Nonce,X-Sync-Proof")
        self.send_header("Access-Control-Allow-Methods","GET,POST,PUT,DELETE,OPTIONS")
        self.send_header("Access-Control-Allow-Private-Network","true")
        self.end_headers()
        if self.command!="OPTIONS":
            try:self.wfile.write(content)
            except (BrokenPipeError,ConnectionResetError):pass
    def do_OPTIONS(self):self.send_result(204,{})
    def handle_sync(self):
        try:
            require(len(self.path)<1000,414,"path_too_long")
            try:size=int(self.headers.get("Content-Length","0"))
            except ValueError:raise SyncError(400,"invalid_length")
            limit=MAX_CHUNK if self.path.startswith("/chunks/") else MAX_BATCH
            require(0<=size<=limit,413,"request_too_large")
            body=self.rfile.read(size);require(len(body)==size)
            ip=self.client_address[0]
            if not self.server.relay.lan and ip in ("127.0.0.1","::1"):
                ip=self.headers.get("X-Real-IP",ip)[:64]
            code,data,binary=self.server.relay.request(self.command,self.path,self.headers,body,ip)
            self.send_result(code,data,binary)
        except SyncError as e:self.send_result(e.status,{"error":e.message})
        except (ValueError,UnicodeError):self.send_result(400,{"error":"invalid_request"})
        except (sqlite3.Error,OSError):self.send_result(503,{"error":"temporary_unavailable"})
    do_GET=do_POST=do_PUT=do_DELETE=handle_sync

_lan_lock=threading.Lock()
_lan_server=None
_lan_root=None
_lan_zeroconf=None
_lan_service=None
_lan_ips=()

def start_lan(root: Path, port=8766):
    global _lan_server,_lan_root,_lan_zeroconf,_lan_service,_lan_ips
    with _lan_lock:
        if _lan_server and _lan_root!=root:
            raise RuntimeError("需要重启 Paperead 后才能更换同步数据目录")
        if _lan_server is None:
            srv=RelayServer(("0.0.0.0",port),Relay(root,lan=True,cache_limit=512*1024**2))
            _lan_server,_lan_root=srv,root
            threading.Thread(target=srv.serve_forever,name="paperead-lan-sync",daemon=True).start()
        # Refresh advertised addresses on network changes, when optional zeroconf is present.
        try:
            from zeroconf import Zeroconf, ServiceInfo
            ips=tuple(sorted({a[4][0] for a in socket.getaddrinfo(socket.gethostname(),None,socket.AF_INET) if not a[4][0].startswith("127.")}))
            if ips and ips!=_lan_ips:
                if _lan_zeroconf is None:_lan_zeroconf=Zeroconf()
                if _lan_service is not None:_lan_zeroconf.unregister_service(_lan_service)
                name=re.sub(r"[^a-z0-9-]","-",socket.gethostname().lower())[:63] or "paperead"
                _lan_service=ServiceInfo("_paperead-sync._tcp.local.",name+"._paperead-sync._tcp.local.",addresses=[socket.inet_aton(ip) for ip in ips],port=_lan_server.server_address[1],server=name+".local.")
                _lan_zeroconf.register_service(_lan_service,allow_name_change=True);_lan_ips=ips
        except Exception:pass # Discovery aid, never blocks relay or changes security properties.
        return _lan_server.server_address[1]

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--data",type=Path,required=True)
    p.add_argument("--host",default="127.0.0.1")
    p.add_argument("--port",type=int,default=8792)
    args=p.parse_args()
    srv=RelayServer((args.host,args.port),Relay(args.data))
    try:srv.serve_forever()
    finally:srv.server_close()

if __name__=="__main__":main()
