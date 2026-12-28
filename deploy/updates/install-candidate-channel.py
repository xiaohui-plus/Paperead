#!/usr/bin/env python3
"""Install a strictly isolated 24-hour private test release alongside empty stable routes.
Run as root on the existing Paperead Nginx host, from a private staging folder.
The signer secret never leaves the server; only scoped bearer URLs are exported.
"""
import base64
import datetime
import grp
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time
from urllib.parse import urlencode

STAGE = Path(__file__).resolve().parent
SITE = Path("/etc/nginx/conf.d/paperead.conf")
HTTPS_INC = Path("/etc/nginx/paperead-updates-https.inc")
HTTP_INC = Path("/etc/nginx/paperead-updates-http.inc")
PRIVATE_ROOT = Path("/var/lib/paperead-updates-private")
PUBLIC_ROOT = Path("/var/lib/paperead-updates-public")
ORIGIN = "https://paperead.cn"
BUILD = "fcea3cdf"
FILES = (
    ("Paperead-Candidate_0.2.52_fcea3cdf_arm64.apk",25441928,
     "283dff8a9cc74b04b0e6ab8461f9845278000aced391ee674042787a9bf41c37",
     "application/vnd.android.package-archive"),
    ("Paperead-Candidate_0.2.52_fcea3cdf_x64-setup.exe",159215658,
     "9dd12f4a6e472190478c28463c802fe3204315e86d5cb2b0b3e133408eed6083",
     "application/octet-stream"),
)

def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024*1024),b""):h.update(block)
    return h.hexdigest()

def checked_call(args):
    # Never disclose the secure-link configuration or raw diagnostics on failure.
    r=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if r.returncode:
        (STAGE/"deployment-diagnostic.log").write_bytes(r.stdout+r.stderr)
        raise RuntimeError("command failed: "+args[0])

def replace_file(path,data,mode):
    tmp=path.with_name(path.name+".paperead-stage-"+str(os.getpid()))
    fd=os.open(str(tmp),os.O_WRONLY|os.O_CREAT|os.O_EXCL,mode)
    try:
        with os.fdopen(fd,"wb") as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
        os.chmod(str(tmp),mode)
        os.replace(str(tmp),str(path))
    finally:
        if tmp.exists():tmp.unlink()

def secure_url(uri,expires,key):
    value=("%d%s %s"%(expires,uri,key)).encode("utf8")
    sig=base64.urlsafe_b64encode(hashlib.md5(value).digest()).decode("ascii").rstrip("=")
    return ORIGIN+uri+"?"+urlencode({"sig":sig,"expires":expires})

def site_config(original):
    lines=original.decode("utf-8").splitlines(True)
    starts=[i for i,l in enumerate(lines) if l.strip()=="server {"]
    replacements=[]
    for start,end in zip(starts,starts[1:]+[len(lines)]):
        section="".join(lines[start:end])
        names=[i for i in range(start,end) if re.fullmatch(r"\s*server_name\s+paperead\.cn\s+www\.paperead\.cn;\s*",lines[i])]
        if not names:continue
        if len(names)!=1:raise RuntimeError("ambiguous website vhost")
        tls=bool(re.search(r"^\s*listen\s+443\s+ssl(?:\s|;)",section,re.M))
        plain=bool(re.search(r"^\s*listen\s+80(?:\s|;)",section,re.M))
        if tls==plain:raise RuntimeError("ambiguous listener")
        replacements.append((names[0]+1,HTTPS_INC if tls else HTTP_INC))
    if len(replacements)!=2 or {p for _,p in replacements}!={HTTPS_INC,HTTP_INC}:
        raise RuntimeError("expected one TLS and one HTTP vhost")
    for index,include in sorted(replacements,reverse=True):
        lines.insert(index,"    include "+str(include)+";\n")
    return "".join(lines).encode("utf-8")

HEADERS="""
    access_log off;
    error_log /dev/null crit;
    autoindex off;
    add_header Cache-Control "private, no-store" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header X-Robots-Tag "noindex, nofollow" always;
    add_header X-Content-Type-Options "nosniff" always;
"""
def https_config(key):
    parts=[]
    # Explicit file whitelist; no public root, no arbitrary user path, no autoindex.
    for name,_,_,ctype in FILES:
        uri="/updates/test/"+name
        file=PRIVATE_ROOT/BUILD/name
        parts.append("""location = %s {
    secure_link $arg_sig,$arg_expires;
    secure_link_md5 "$secure_link_expires$uri %s";
    if ($secure_link = "") { return 403; }
    if ($secure_link = "0") { return 410; }
    limit_except GET { deny all; }
    alias %s;
    default_type %s;
    add_header Content-Disposition 'attachment; filename="%s"' always;
%s}
"""%(uri,key,file,ctype,name,HEADERS))
    # Unknown test and private paths are explicitly not routed to Node or public files.
    parts.append("location ^~ /updates/test/ { access_log off; error_log /dev/null crit; return 404; }\n")
    parts.append("location ^~ /updates/private/ { access_log off; return 404; }\n")
    for name in ("latest.json","android.json"):
        parts.append("""location = /updates/stable/%s {
    root %s;
    try_files $uri =404;
    limit_except GET { deny all; }
    default_type application/json;
    autoindex off;
    access_log off;
    add_header Cache-Control "no-cache" always;
    add_header Access-Control-Allow-Origin "*" always;
    add_header X-Content-Type-Options "nosniff" always;
}
"""%(name,PUBLIC_ROOT))
    # Versioned production files are separate from all test files. No directory access.
    parts.append("""location ~ ^/updates/stable/artifacts/v[0-9]+\.[0-9]+\.[0-9]+/Paperead_[0-9]+\.[0-9]+\.[0-9]+_[a-zA-Z0-9_-]+\.(?:apk|exe|zip)(?:\.sig)?$ {
    root %s;
    try_files $uri =404;
    limit_except GET { deny all; }
    default_type application/octet-stream;
    autoindex off;
    access_log off;
    add_header Cache-Control "public, max-age=31536000, immutable" always;
    add_header Access-Control-Allow-Origin "*" always;
    add_header X-Content-Type-Options "nosniff" always;
}
location /updates/stable/ { access_log off; return 404; }
"""%PUBLIC_ROOT)
    return "".join(parts).encode("utf8")

def local_code(url,range_get=False):
    # Transfer secret URL via stdin, never argv or stdout.
    cfg='url = "%s"\nresolve = "paperead.cn:443:127.0.0.1"\nsilent\nshow-error\nmax-time = 12\noutput = "/dev/null"\nwrite-out = "%%{http_code}"\n'%url
    cfg+=('range = "0-63"\n' if range_get else 'head\n')
    res=subprocess.run(["curl","--config","-"],input=cfg.encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if res.returncode:raise RuntimeError("TLS probe failed")
    return res.stdout.decode("ascii")

def main():
    if os.geteuid()!=0 or not str(STAGE).startswith("/var/tmp/paperead-update-stage."):raise RuntimeError("private staging required")
    os.umask(0o077)
    for target in (HTTPS_INC,HTTP_INC,PRIVATE_ROOT,PUBLIC_ROOT):
        if target.exists():raise RuntimeError("existing distribution path: stop")
    for name,size,expected,_ in FILES:
        p=STAGE/name
        if not p.is_file() or p.is_symlink() or p.stat().st_size!=size or digest(p)!=expected:
            raise RuntimeError("candidate checksum or size mismatch")
    info=subprocess.run(["nginx","-V"],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if b"--with-http_secure_link_module" not in info.stdout+info.stderr:raise RuntimeError("secure link module missing")
    original=SITE.read_bytes()
    updated=site_config(original)
    mode=SITE.stat().st_mode&0o777
    backup=Path("/root")/("paperead-updates-rollback-"+datetime.datetime.utcnow().strftime("%Y%m%d-%H%M%S")+"-"+str(os.getpid()))
    backup.mkdir(mode=0o700)
    shutil.copy2(str(SITE),str(backup/"paperead.conf"))
    nginx_gid=grp.getgrnam("nginx").gr_gid
    private_dir=PRIVATE_ROOT/BUILD
    PRIVATE_ROOT.mkdir(mode=0o750);os.chown(str(PRIVATE_ROOT),0,nginx_gid);os.chmod(str(PRIVATE_ROOT),0o750)
    private_dir.mkdir(mode=0o750);os.chown(str(private_dir),0,nginx_gid);os.chmod(str(private_dir),0o750)
    for name,size,expected,_ in FILES:
        p=private_dir/name
        shutil.copyfile(str(STAGE/name),str(p));os.chown(str(p),0,nginx_gid);os.chmod(str(p),0o640)
        if p.stat().st_size!=size or digest(p)!=expected:raise RuntimeError("private artifact checksum mismatch")
        checked_call(["runuser","-u","nginx","--","test","-r",str(p)])
    # Empty stable tree, no manifests or candidate copies.
    public_dir=PUBLIC_ROOT/"updates"/"stable"/"artifacts"
    public_dir.mkdir(parents=True,mode=0o755)
    for d in (PUBLIC_ROOT,PUBLIC_ROOT/"updates",PUBLIC_ROOT/"updates"/"stable",public_dir):os.chmod(str(d),0o755)
    key=secrets.token_hex(32)
    expires=int(time.time())+23*3600+50*60
    rows=[];expired=[]
    for name,size,sha,_ in FILES:
        uri="/updates/test/"+name
        rows.append({"name":name,"size":size,"sha256":sha,"url":secure_url(uri,expires,key)})
        expired.append(secure_url(uri,int(time.time())-60,key))
    try:
        replace_file(HTTPS_INC,https_config(key),0o600)
        replace_file(HTTP_INC,b"location ^~ /updates/test/ { access_log off; error_log /dev/null crit; return 404; }\n",0o644)
        replace_file(SITE,updated,mode)
        checked_call(["nginx","-t"])
        checked_call(["systemctl","reload","nginx"])
        for url,status in [(ORIGIN+"/","200"),(ORIGIN+"/download/android","503"),(ORIGIN+"/updates/stable/latest.json","404"),(ORIGIN+"/updates/stable/android.json","404"),(ORIGIN+"/updates/test/unknown.apk","404"),(ORIGIN+"/updates/private/test.apk","404")]:
            if local_code(url)!=status:raise RuntimeError("existing route or empty channel verification failed")
        for row,old in zip(rows,expired):
            unsigned=row["url"].split("?")[0]
            statuses=(local_code(unsigned),local_code(old),local_code(row["url"],True))
            if statuses!=("403","410","206"):
                raise RuntimeError("private authorization/range verification failed: "+",".join(statuses))
    except BaseException:
        replace_file(SITE,original,mode)
        for p in (HTTPS_INC,HTTP_INC):
            if p.exists():p.unlink()
        checked_call(["nginx","-t"]);checked_call(["systemctl","reload","nginx"])
        raise
    # Only export expiring capabilities to a root-only file, never stdout.
    receipt={"expires_utc":datetime.datetime.utcfromtimestamp(expires).isoformat()+"Z","files":rows,"expired_test_urls":expired}
    (STAGE/"private-links.json").write_text(json.dumps(receipt,indent=2),encoding="utf8")
    os.chmod(str(STAGE/"private-links.json"),0o600)
    # Exact-file cleanup after expiry is optional; access expires cryptographically even on reboot.
    timer=subprocess.run(["systemd-run","--unit=paperead-test-fcea3cdf-cleanup","--on-active=24h","/usr/bin/rm","-f","--"]+[str(private_dir/row[0]) for row in FILES],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    print("Nginx private download gate and empty stable routes verified; rollback backup",backup)
    print("expires UTC",receipt["expires_utc"],"automatic cleanup timer",timer.returncode==0)
    print("Candidates byte-for-byte verified; authorization 403, expired 410, signed Range 206.")
if __name__=="__main__":
    if sys.argv[1:]==["--android-only"]:
        FILES=(FILES[0],)
    elif sys.argv[1:]:
        raise SystemExit("expected optional --android-only")
    main()
