"""Actual public TURN loopback-to-own-external-peer probe (no user data).

Creates an isolated ephemeral synthetic sync group to obtain short-lived
credentials through the authenticated ICE API; verifies challenge, allocation,
permission, both directions of UDP relay, and releases the group and allocation.
Never print addresses, credentials or paper content.
"""
import base64, hashlib, hmac, json, os, socket, struct, sys, time, uuid
from pathlib import Path
import httpx
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from server.device_sync_v2 import proof

COOKIE=0x2112A442
BASE="https://paperead.cn/api/paperead/sync-v2"
SERVER=("paperead.cn",3478)
def attr(t,v):
 return struct.pack("!HH",t,len(v))+v+b"\0"*((-len(v))%4)
def build(typ,tx,attrs=b"",k=None):
 head=struct.pack("!HHI",typ,len(attrs)+(24 if k else 0),COOKIE)+tx
 raw=head+attrs
 if k:raw+=attr(8,hmac.new(k,raw,hashlib.sha1).digest())
 return raw
def parse(data):
 assert len(data)>=20 and int.from_bytes(data[4:8],"big")==COOKIE,"Invalid STUN envelope"
 t,n=struct.unpack("!HH",data[:4]);assert len(data)>=20+n
 tx=data[8:20];offset=20;attrs={}
 while offset<20+n:
  tag,size=struct.unpack("!HH",data[offset:offset+4]);v=data[offset+4:offset+4+size];attrs[tag]=v;offset+=4+(size+3)//4*4
 return t,tx,attrs
def xoraddr(v):
 assert len(v)>=8 and v[1]==1,"Expected IPv4"
 port=int.from_bytes(v[2:4],"big")^(COOKIE>>16)
 address=socket.inet_ntoa(bytes(a^b for a,b in zip(v[4:8],struct.pack("!I",COOKIE))))
 return address,port
def addrattr(address,port):
 return b"\0\1"+struct.pack("!H",port^(COOKIE>>16))+bytes(a^b for a,b in zip(socket.inet_aton(address),struct.pack("!I",COOKIE)))
def request(sock,typ,attrs=b"",key=None):
 tx=os.urandom(12);msg=build(typ,tx,attrs,key)
 for _ in range(3):
  sock.sendto(msg,SERVER);until=time.monotonic()+2
  while time.monotonic()<until:
   try:data,_=sock.recvfrom(65536)
   except socket.timeout:break
   t,x,a=parse(data)
   if x==tx:return t,a
 raise TimeoutError("No matching response")
def auth_user():
 g,d=uuid.uuid4().hex,uuid.uuid4().hex;k=uuid.uuid4().hex+uuid.uuid4().hex
 c=httpx.Client(trust_env=False,timeout=10)
 def call(method,path,data=None):
  b=json.dumps(data,separators=(',',':')).encode() if data else b''
  ts=str(int(time.time()));nonce=uuid.uuid4().hex
  headers={'X-Sync-Group':g,'X-Sync-Device':d,'X-Sync-Time':ts,'X-Sync-Nonce':nonce,'X-Sync-Proof':proof(k,method,path,g,d,ts,nonce,b)}
  if b:headers['Content-Type']='application/json'
  return c.request(method,BASE+path,content=b,headers=headers)
 call("POST","/groups",{'group':g,'device':d,'verifier':k}).raise_for_status()
 return call

call=None
try:
 with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as a,socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as b:
  a.settimeout(2);b.settimeout(2)
  t,attrs=request(b,1);assert t==0x0101 and 0x20 in attrs
  peer,peerport=xoraddr(attrs[0x20])
  print("External STUN binding verified")
  call=auth_user();r=call("GET","/ice");r.raise_for_status()
  cfg=next((x for x in r.json()["iceServers"] if "username" in x),None)
  assert cfg,"No authenticated TURN configuration advertised"
  name=cfg["username"].encode();pw=cfg["credential"].encode()
  transport=attr(0x19,b"\x11\0\0\0")
  t,challenge=request(a,3,transport)
  assert t==0x0113 and 0x14 in challenge and 0x15 in challenge,"Anonymous allocation not rejected"
  realm=challenge[0x14];nonce=challenge[0x15]
  integrity=hashlib.md5(name+b":"+realm+b":"+pw).digest()
  auth=attr(6,name)+attr(0x14,realm)+attr(0x15,nonce)
  t,allocated=request(a,3,transport+auth,integrity)
  assert t==0x0103 and 0x16 in allocated,"Authenticated allocation failed"
  relay,relayport=xoraddr(allocated[0x16])
  assert 49160<=relayport<=49191,"Relay port outside configured range"
  t,_=request(a,8,attr(0x12,addrattr(peer,peerport))+auth,integrity)
  assert t==0x0108,"Permission creation failed"
  message=b"paperead-synthetic-"+os.urandom(12)
  # Prime the external peer NAT filter first; on endpoint-dependent NAT the
  # mapped port for the allocation can differ from the STUN listener mapping.
  b.sendto(message,(relay,relayport))
  a.settimeout(5)
  until=time.monotonic()+5
  while True:
   if time.monotonic()>until:raise AssertionError("External UDP relay port did not receive peer packet")
   data,_=a.recvfrom(65536);typ,_,fields=parse(data)
   if typ==0x0017 and fields.get(0x13)==message:
    actual_peer,actual_port=xoraddr(fields[0x12])
    break
  assert actual_peer==peer,"Unexpected peer address"
  response=b"return-"+message
  add=attr(0x12,addrattr(actual_peer,actual_port))+attr(0x13,response)
  a.sendto(build(0x0016,os.urandom(12),add),SERVER)
  b.settimeout(5);data,_=b.recvfrom(1024);assert data==response,"TURN send did not reach primed external peer"
  print("Authenticated TURN allocation + UDP relay range verified in both directions")
  request(a,4,attr(0x0d,b"\0\0\0\0")+auth,integrity)
finally:
 if call:print("Synthetic TURN group cleanup:",call("DELETE","/group").status_code)
