"""Text-only mobile reading AI uses the real compatible client, not a paid model."""
import importlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from fastapi.testclient import TestClient


def test_mobile_ai_local_document_endpoint(monkeypatch, tmp_path):
    received = []
    class ModelHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            received.append((self.headers.get("Authorization"), body))
            reply = b""
            for text in ("synthetic ", "model reply"):
                event = {"id":"test","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"content":text},"finish_reason":None}]}
                reply += ("data: " + json.dumps(event) + "\n\n").encode()
            reply += b"data: [DONE]\n\n"
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(reply)))
            self.end_headers()
            self.wfile.write(reply)
        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), ModelHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        root = tmp_path / "lib"
        root.mkdir()
        url = f"http://127.0.0.1:{server.server_port}/v1"
        secret = "synthetic-local-key"
        (root / "model-settings.json").write_text(json.dumps({"settings":{"models":[{"id":"m1","kind":"answer","baseUrl":url,"apiKey":secret,"model":"test"}],"active":{"answer":"m1"}}}), encoding="utf-8")
        monkeypatch.setenv("PAPEREAD_DATA", str(root))
        monkeypatch.setenv("PAPEREAD_MOCK", "1")
        monkeypatch.setenv("PAPEREAD_TOKEN", "synthetic-pair-token")
        monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")
        import server.main as main
        importlib.reload(main)
        client = TestClient(main.app)
        headers = {"X-Paperead-Token":"synthetic-pair-token", "X-Paperead-Local-Action":"reading-prompt"}
        payload = {"config":{"base_url":url, "api_key":"stored:model:m1", "model":"test"}, "messages":[{"role":"system","content":"Only use supplied text."},{"role":"user","content":"Synthetic PDF paragraph."}], "max_tokens":100}
        path = "/api/reading/prompt/stream"
        assert client.post(path, json=payload).status_code == 403
        assert client.post(path, json=payload, headers={"X-Paperead-Token":"synthetic-pair-token"}).status_code == 403
        assert client.post(path, json=payload, headers={**headers,"Origin":"https://untrusted.invalid"}).status_code == 403
        assert client.post(path, json={**payload, "messages":[{"role":"tool","content":"bad"}]}, headers=headers).status_code == 422
        assert client.post(path, json={**payload, "messages":[{"role":"user","content":"x"*40001}]}, headers=headers).status_code == 422
        assert not received
        response = client.post(path, json=payload, headers=headers)
        assert response.status_code == 200, response.text
        events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
        assert [e["type"] for e in events] == ["delta","delta","done"], events
        assert "".join(e.get("text","") for e in events) == "synthetic model reply"
        assert secret not in response.text
        assert len(received) == 1
        authorization, body = received[0]
        assert authorization == "Bearer " + secret
        assert body["messages"] == payload["messages"]
        assert "tools" not in body
        assert client.get("/api/papers/localpdf-synthetic/reading-available",headers=headers).json() == {"available":False}
        assert not main.store.get("localpdf-synthetic")
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)
