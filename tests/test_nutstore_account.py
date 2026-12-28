import asyncio,base64
import httpx,pytest
from server.nutstore import request_nutstore,validate_account_write,ACCOUNT_FOLDER

BASE={'account':'synthetic@example.invalid','password':'fixture','path':'','body':''}
PDF=b'%PDF-1.7\nsynthetic original\n'
ENCODED=base64.b64encode(PDF).decode()

@pytest.mark.parametrize('segments', [[],['wrong','file.pdf'],[ACCOUNT_FOLDER,'../file.pdf'],[ACCOUNT_FOLDER,'a/b.pdf'],[ACCOUNT_FOLDER,'a\\b.pdf'],[ACCOUNT_FOLDER,'%2e%2e.pdf'],[ACCOUNT_FOLDER,'file.exe'],[ACCOUNT_FOLDER,'sub','file.pdf'],['Paperead-v1','file.pdf']])
def test_publish_is_confined_to_own_dedicated_directory(segments):
 with pytest.raises(ValueError):validate_account_write(dict(BASE,method='PUBLISH',segments=segments,body=ENCODED))

def test_account_write_requires_valid_original_and_condition():
 calls=[]
 def handler(req):
  calls.append(req);assert req.url.host=='dav.jianguoyun.com' and req.url.scheme=='https'
  if req.method=='MKCOL':
   assert req.url.path=='/dav/Paperead Library/' and not req.content
   return httpx.Response(201)
  assert req.method=='PUT' and req.url.path=='/dav/Paperead Library/fixture.pdf' and req.headers['if-none-match']=='*'
  assert req.content==PDF
  return httpx.Response(412)
 tr=httpx.MockTransport(handler)
 assert asyncio.run(request_nutstore(dict(BASE,method='CREATE_LIBRARY',segments=[ACCOUNT_FOLDER]),transport=tr))['status']==201
 assert asyncio.run(request_nutstore(dict(BASE,method='PUBLISH',segments=[ACCOUNT_FOLDER,'fixture.pdf'],body=ENCODED),transport=tr))['status']==412
 assert len(calls)==2
 for body in ['',base64.b64encode(b'<script>').decode()]:
  with pytest.raises(ValueError):validate_account_write(dict(BASE,method='PUBLISH',segments=[ACCOUNT_FOLDER,'fixture.pdf'],body=body))
 with pytest.raises(ValueError):validate_account_write(dict(BASE,method='CREATE_LIBRARY',segments=['wrong']))
