#!/usr/bin/env python3
"""Append the approved Windows candidate to the existing APK-only private channel."""
import datetime
import grp
import json
import os
from pathlib import Path
import runpy
import secrets
import shutil
import subprocess
import time
from urllib.parse import parse_qs,urlsplit

def main():
    os.umask(0o077)
    stage=Path(__file__).resolve().parent
    if os.geteuid()!=0 or not str(stage).startswith("/var/tmp/paperead-update-stage."):
        raise RuntimeError("private root staging required")
    h=runpy.run_path(str(stage/"install-update-channel.py"))
    include=h["HTTPS_INC"]
    private_dir=h["PRIVATE_ROOT"]/h["BUILD"]
    name,size,expected,ctype=h["FILES"][1]
    apk_name=h["FILES"][0][0]
    source=stage/name
    dest=private_dir/name
    if not source.is_file() or source.is_symlink() or source.stat().st_size!=size or h["digest"](source)!=expected:
        raise RuntimeError("Windows file absent, changed, or already installed")
    old=include.read_bytes()
    if old.count(("/updates/test/"+apk_name).encode())!=1 or ("/updates/test/"+name).encode() in old:
        raise RuntimeError("unexpected existing test include")
    if h["SITE"].read_text(encoding="utf8").count("include "+str(include)+";")!=1:
        raise RuntimeError("existing HTTPS include not active")
    receipt=json.loads((stage/"private-links.json").read_text(encoding="utf8"))
    original=receipt["files"][0]
    exp=int(parse_qs(urlsplit(original["url"]).query)["expires"][0])
    if not 120<exp-int(time.time())<24*3600:
        raise RuntimeError("existing APK links not within expiry window")
    # Confirm the prior APK still resolves before changing anything.
    if h["local_code"](original["url"],True)!="206":
        raise RuntimeError("prior APK channel unavailable")
    if dest.exists():
        if dest.is_symlink() or not dest.is_file() or dest.stat().st_size!=size or h["digest"](dest)!=expected:
            raise RuntimeError("unexpected existing private Windows file")
    else:
        shutil.copyfile(str(source),str(dest))
    os.chown(str(dest),0,grp.getgrnam("nginx").gr_gid);os.chmod(str(dest),0o640)
    if dest.stat().st_size!=size or h["digest"](dest)!=expected:
        raise RuntimeError("private Windows hash mismatch")
    h["checked_call"](["runuser","-u","nginx","--","test","-r",str(dest)])
    key=secrets.token_hex(32)
    uri="/updates/test/"+name
    url=h["secure_url"](uri,exp,key)
    expired=h["secure_url"](uri,int(time.time())-60,key)
    stanza="""location = %s {
    secure_link $arg_sig,$arg_expires;
    secure_link_md5 "$secure_link_expires$uri %s";
    if ($secure_link = "") { return 403; }
    if ($secure_link = "0") { return 410; }
    limit_except GET { deny all; }
    alias %s;
    default_type %s;
    add_header Content-Disposition 'attachment; filename="%s"' always;
%s}
"""%(uri,key,dest,ctype,name,h["HEADERS"])
    # Backup contains the existing signer key; root-only, never export or print.
    backup=Path("/root")/("paperead-updates-windows-rollback-"+datetime.datetime.utcnow().strftime("%Y%m%d-%H%M%S")+"-"+str(os.getpid()))
    backup.mkdir(mode=0o700)
    shutil.copy2(str(include),str(backup/"paperead-updates-https.inc"))
    try:
        h["replace_file"](include,old+b"\n"+stanza.encode("utf8"),0o600)
        h["checked_call"](["nginx","-t"]);h["checked_call"](["systemctl","reload","nginx"])
        # Reload is asynchronous; old workers may briefly return 404. Readiness
        # probes are only HEAD/64-byte Range, and we never accept another status.
        for attempt in range(8):
            time.sleep(1)
            status=(h["local_code"](h["ORIGIN"]+uri),h["local_code"](expired),h["local_code"](url,True),h["local_code"](original["url"],True))
            if status==("403","410","206","206"):break
        else:raise RuntimeError("private authorization/range check failed "+",".join(status))
        for path,code in (("/", "200"),("/download/android","503"),("/updates/stable/latest.json","404"),("/updates/stable/android.json","404")):
            if h["local_code"](h["ORIGIN"]+path)!=code:raise RuntimeError("stable/home route changed")
    except BaseException:
        h["replace_file"](include,old,0o600)
        h["checked_call"](["nginx","-t"]);h["checked_call"](["systemctl","reload","nginx"])
        raise
    result={"expires_utc":receipt["expires_utc"],"files":[{"name":name,"size":size,"sha256":expected,"url":url}],"expired_test_urls":[expired]}
    p=stage/"windows-private-links.json"
    p.write_text(json.dumps(result,indent=2),encoding="utf8");os.chmod(str(p),0o600)
    timer=subprocess.run(["systemd-run","--unit=paperead-test-fcea3cdf-windows-cleanup","--on-active=24h","/usr/bin/rm","-f","--",str(dest)],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    print("Windows private route and prior APK verified; stable unchanged; backup",backup)
    print("expires UTC",result["expires_utc"],"automatic cleanup timer",timer.returncode==0)
if __name__=="__main__":main()
