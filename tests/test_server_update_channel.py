import base64,hashlib,runpy,sys
from pathlib import Path,PurePosixPath
from urllib.parse import parse_qs,urlsplit
import types

def load():
    path=Path(__file__).resolve().parents[1]/"deploy"/"updates"/"install-candidate-channel.py"
    # The deploy script runs only on Linux; these pure configuration functions
    # can also be tested on Windows without the POSIX group database.
    if sys.platform=="win32":
        sys.modules.setdefault("grp",types.ModuleType("grp"))
    h=runpy.run_path(str(path))
    # The generated deployment target is Linux regardless of the test host.
    g=h["site_config"].__globals__
    for key in ("HTTPS_INC","HTTP_INC","PRIVATE_ROOT","PUBLIC_ROOT"):
        g[key]=PurePosixPath(str(g[key]).replace("\\","/"))
    return h

def test_site_config_isolated_tls_and_http():
    h=load()
    fixture=b"""upstream elsewhere { server 127.0.0.1:99; }
server {
 server_name paperead.cn www.paperead.cn;
 listen 443 ssl;
 location / { proxy_pass http://127.0.0.1:3000; }
}
server {
 listen 80;
 server_name paperead.cn www.paperead.cn;
 location / { return 301 https://$host$request_uri; }
}
"""
    output=h["site_config"](fixture)
    assert output.count(b"include /etc/nginx/paperead-updates-https.inc;")==1
    assert output.count(b"include /etc/nginx/paperead-updates-http.inc;")==1
    assert b"proxy_pass http://127.0.0.1:3000" in output

def test_test_files_and_stable_manifests_separate():
    h=load()
    sample=h["https_config"]("0"*64).decode()
    assert sample.count("secure_link $arg_sig,$arg_expires;")==2
    assert "if ($secure_link = \"\") { return 403; }" in sample
    assert "if ($secure_link = \"0\") { return 410; }" in sample
    assert "location = /updates/stable/latest.json" in sample
    assert "location = /updates/stable/android.json" in sample
    assert "try_files $uri =404" in sample
    for name,*_ in h["FILES"]:
        assert "location = /updates/test/"+name in sample
        assert "alias /var/lib/paperead-updates-private/" in sample
        assert "/updates/stable/artifacts/"+name not in sample
    assert "autoindex off" in sample and "no-referrer" in sample

def test_signature_binds_expiry_and_exact_file():
    h=load();key="0"*64;expiry=1999999999;uri="/updates/test/example.apk"
    one=h["secure_url"](uri,expiry,key)
    q=parse_qs(urlsplit(one).query)
    expected=base64.urlsafe_b64encode(hashlib.md5(("%d%s %s"%(expiry,uri,key)).encode()).digest()).decode().rstrip("=")
    assert q["sig"]==[expected] and q["expires"]==[str(expiry)]
    assert one!=h["secure_url"](uri,expiry+1,key)
    assert one!=h["secure_url"]("/updates/test/other.apk",expiry,key)
