import BackgroundTasks
import CryptoKit
import Foundation
import Security
import Tauri

private typealias JSON = [String: Any]
private struct BridgeArgs: Decodable { let payload: String }
private struct Failure: Error {}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private final class BackgroundSync {
    static let shared = BackgroundSync()
    private let identifier = "com.paperead.desktop.sync-refresh"
    private let base = "https://paperead.cn/api/paperead/sync-v2"
    private let lock = NSRecursiveLock()
    private let maxInbox = 8 * 1024 * 1024
    private var registered = false
    private var submitting = false
    private var running = false
    private let delegate = NoRedirect()
    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 8
        c.timeoutIntervalForResource = 10
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration:c, delegate:delegate, delegateQueue:nil)
    }()
    private func withLock<T>(_ block: () throws -> T) rethrows -> T {
        lock.lock(); defer { lock.unlock() }; return try block()
    }
    private func storage() throws -> URL {
        let root = try FileManager.default.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
        var dir = root.appendingPathComponent("PapereadSyncBackground",isDirectory:true)
        try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication])
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        return dir.appendingPathComponent("state.json")
    }
    private func read() -> JSON {
        guard let url = try? storage(), let data = try? Data(contentsOf:url),
              let object = try? JSONSerialization.jsonObject(with:data) as? JSON else { return [:] }
        return object
    }
    private func save(_ state: JSON) throws {
        let data = try JSONSerialization.data(withJSONObject:state)
        try data.write(to:storage(),options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
    }
    private func id(_ value:Any?) -> String { value as? String ?? "" }
    private func validId(_ value:Any?) -> Bool { id(value).range(of:"^[a-f0-9]{32}$",options:.regularExpression) != nil }
    private func same(_ state:JSON,_ other:JSON) -> Bool {
        validId(state["group"]) && id(state["group"]) == id(other["group"]) && id(state["device"]) == id(other["device"])
    }
    private func hex(_ data:Data) -> String { data.map { String(format:"%02x",$0) }.joined() }
    private func randomHex() throws -> String {
        var data = Data(repeating:0,count:16)
        let status = data.withUnsafeMutableBytes { ptr in SecRandomCopyBytes(kSecRandomDefault,16,ptr.baseAddress!) }
        guard status == errSecSuccess else { throw Failure() }; return hex(data)
    }
    private func rawHex(_ value:String) throws -> Data {
        guard value.count == 64 else { throw Failure() }
        var bytes=Data()
        var index=value.startIndex
        while index < value.endIndex {
            let end=value.index(index,offsetBy:2)
            guard let byte=UInt8(value[index..<end],radix:16) else { throw Failure() }
            bytes.append(byte);index=end
        }
        return bytes
    }
    private func active(_ snapshot:JSON) -> Bool {
        withLock { let current=read();return same(current,snapshot) && id(current["epoch"]) == id(snapshot["epoch"]) }
    }
    // Called at native app startup before UIApplication's launch sequence completes.
    func register() {
        withLock {
            guard !registered else { return }
            guard (Bundle.main.object(forInfoDictionaryKey:"BGTaskSchedulerPermittedIdentifiers") as? [String])?.contains(identifier) == true else { return }
            registered = BGTaskScheduler.shared.register(forTaskWithIdentifier:identifier,using:nil) { task in
                guard let refresh=task as? BGAppRefreshTask else { task.setTaskCompleted(success:false);return }
                self.handle(refresh)
            }
        }
    }
    private func schedule() {
        withLock {
            guard registered && !submitting && validId(read()["group"]) else { return }
            submitting=true
            BGTaskScheduler.shared.getPendingTaskRequests { requests in
                self.withLock {
                    self.submitting=false
                    guard requests.first(where:{$0.identifier == self.identifier}) == nil,
                          self.validId(self.read()["group"]) else { return }
                    let request=BGAppRefreshTaskRequest(identifier:self.identifier)
                    request.earliestBeginDate=Date(timeIntervalSinceNow:15*60)
                    // iOS may decline when Background App Refresh is disabled. Foreground remains functional.
                    try? BGTaskScheduler.shared.submit(request)
                }
            }
        }
    }
    private func handle(_ task:BGAppRefreshTask) {
        schedule()
        let work=Task {
            let success=await run()
            task.setTaskCompleted(success:success && !Task.isCancelled)
        }
        task.expirationHandler={ work.cancel() }
    }
    func transact(_ request:JSON) throws -> JSON {
        try withLock {
            var state=read()
            switch id(request["action"]) {
            case "publish":
                guard request["enabled"] as? Bool == true else {
                    if same(state,request) {
                        // Stop the user's background pairing; stale jobs fail active() checks.
                        try? FileManager.default.removeItem(at:storage())
                        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier:identifier)
                    }
                    return [:]
                }
                guard validId(request["group"]), validId(request["device"]),
                      id(request["verifier"]).range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil else { throw Failure() }
                if !same(state,request) { state=[:] }
                state["group"]=id(request["group"]);state["device"]=id(request["device"])
                state["verifier"]=id(request["verifier"])
                if state["epoch"] == nil { state["epoch"]=try randomHex() }
                state["cursor"]=max(state["cursor"] as? Int ?? 0, request["cursor"] as? Int ?? 0)
                let accepted=Set(state["accepted"] as? [String] ?? [])
                state["outgoing"]=Array((request["outgoing"] as? [JSON] ?? []).filter {
                    validId($0["id"]) && id($0["actor"]) == id(request["device"]) &&
                        (24...256*1024).contains(id($0["cipher"]).count) && !accepted.contains(id($0["id"]))
                }.prefix(32))
                try save(state);schedule();return [:]
            case "drain":
                guard same(state,request) else { return [:] }
                return ["events":state["inbox"] as? [JSON] ?? [],"accepted":state["accepted"] as? [String] ?? []]
            case "confirm":
                guard same(state,request) else { return [:] }
                let events=Set(request["events"] as? [String] ?? []), accepted=Set(request["accepted"] as? [String] ?? [])
                state["inbox"]=(state["inbox"] as? [JSON] ?? []).filter{ !events.contains(id($0["id"])) }
                state["accepted"]=(state["accepted"] as? [String] ?? []).filter{ !accepted.contains($0) }
                try save(state);return [:]
            default:throw Failure()
            }
        }
    }
    private func request(_ state:JSON,_ method:String,_ path:String,_ body:Data=Data()) async throws -> JSON {
        try Task.checkCancellation()
        let timestamp=String(Int(Date().timeIntervalSince1970)), nonce=try randomHex()
        let group=id(state["group"]),device=id(state["device"])
        let hash=hex(Data(SHA256.hash(data:body)))
        let message=[method,path,group,device,timestamp,nonce,hash].joined(separator:"\n")
        let signature=hex(Data(HMAC<SHA256>.authenticationCode(for:Data(message.utf8),using:SymmetricKey(data:try rawHex(id(state["verifier"]))))))
        guard let url=URL(string:base+path) else { throw Failure() }
        var req=URLRequest(url:url)
        req.httpMethod=method
        req.setValue(group,forHTTPHeaderField:"X-Sync-Group")
        req.setValue(device,forHTTPHeaderField:"X-Sync-Device")
        req.setValue(timestamp,forHTTPHeaderField:"X-Sync-Time")
        req.setValue(nonce,forHTTPHeaderField:"X-Sync-Nonce")
        req.setValue(signature,forHTTPHeaderField:"X-Sync-Proof")
        if !body.isEmpty { req.httpBody=body;req.setValue("application/json",forHTTPHeaderField:"Content-Type") }
        let (data,response)=try await session.data(for:req)
        guard let response=response as? HTTPURLResponse,(200..<300).contains(response.statusCode),data.count <= maxInbox + 1024*1024,
              let result=try JSONSerialization.jsonObject(with:data) as? JSON else { throw Failure() }
        return result
    }
    private func run() async -> Bool {
        let snapshot:JSON?=withLock {
            if running {return nil}
            running=true;return read()
        }
        guard let snapshot=snapshot else { return true }
        defer { withLock {running=false} }
        guard validId(snapshot["group"]) else { return true }
        do {
            var outgoing:[JSON]=[], size=0
            for event in snapshot["outgoing"] as? [JSON] ?? [] {
                let count=try JSONSerialization.data(withJSONObject:event).count
                if size+count > 650000 { break };size+=count;outgoing.append(event)
            }
            if !outgoing.isEmpty && active(snapshot) {
                let response=try await request(snapshot,"POST","/events",JSONSerialization.data(withJSONObject:["events":outgoing]))
                let accepted=Set(response["accepted"] as? [String] ?? []).intersection(outgoing.map{id($0["id"])})
                try withLock {
                    if active(snapshot) {
                        var state=read()
                        state["accepted"]=Array(Set(state["accepted"] as? [String] ?? []).union(accepted))
                        state["outgoing"]=(state["outgoing"] as? [JSON] ?? []).filter{!accepted.contains(id($0["id"]))}
                        try save(state)
                    }
                }
            }
            try Task.checkCancellation()
            if active(snapshot) {
                let state=withLock{read()}
                if (try JSONSerialization.data(withJSONObject:state["inbox"] as? [JSON] ?? []).count) < maxInbox {
                    let response=try await request(snapshot,"GET","/events?after="+String(state["cursor"] as? Int ?? 0))
                    try withLock {
                        if active(snapshot) {
                            var latest=read(), seen=Set<String>()
                            let incoming=((latest["inbox"] as? [JSON] ?? [])+(response["events"] as? [JSON] ?? [])).filter { seen.insert(id($0["id"])).inserted }
                            if try JSONSerialization.data(withJSONObject:incoming).count <= maxInbox {
                                latest["inbox"]=incoming
                                latest["cursor"]=max(latest["cursor"] as? Int ?? 0,response["cursor"] as? Int ?? 0)
                                try save(latest)
                            }
                        }
                    }
                }
            }
            return !Task.isCancelled
        } catch { return false }
    }
}

final class SyncBackgroundPlugin: Plugin {
    @objc func transact(_ invoke: Invoke) {
        do {
            let args=try invoke.parseArgs(BridgeArgs.self)
            guard let request=try JSONSerialization.jsonObject(with:Data(args.payload.utf8)) as? JSON else { throw Failure() }
            let result=try BackgroundSync.shared.transact(request)
            let json=try JSONSerialization.data(withJSONObject:result)
            invoke.resolve(["result":String(decoding:json,as:UTF8.self)])
        } catch { invoke.reject("native sync background unavailable") }
    }
}

@_cdecl("paperead_register_sync_background")
public func registerSyncBackground() { BackgroundSync.shared.register() }

@_cdecl("init_plugin_sync_background")
public func initSyncBackground() -> Plugin { SyncBackgroundPlugin() }
