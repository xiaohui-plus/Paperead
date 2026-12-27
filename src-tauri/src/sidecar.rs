use std::fs::OpenOptions;
use std::net::TcpListener;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use rand::RngCore;
use tauri::AppHandle;

use crate::desktop::{api, paths};
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(windows)]
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct Sidecar {
    pub child: Child,
    pub port: u16,
    pub token: String,
    #[cfg(windows)]
    job: Option<isize>,
}

impl Sidecar {
    /// `agent` is the already-reserved research-agent endpoint. It is injected
    /// into the Python process environment so the proxy can reach the agent
    /// without a handshake file on disk.
    pub fn start(app: &AppHandle, agent: Option<(u16, String)>) -> Result<Self, String> {
        let data_dir = paths::ensure_data_dir(app);
        let port = stable_port()?;
        let token = random_token();
        let executable = paths::sidecar_path(app)?;

        paths::log_line(
            app,
            &format!(
                "spawn sidecar={} port={} data={}",
                executable.display(),
                port,
                data_dir.display()
            ),
        );

        let mut command = Command::new(&executable);
        let stdout = OpenOptions::new()
            .create(true)
            .append(true)
            .open(data_dir.join("logs").join("server.log"))
            .map_err(|error| format!("打开 sidecar 日志失败：{error}"))?;
        let stderr = stdout
            .try_clone()
            .map_err(|error| format!("复制 sidecar 日志句柄失败：{error}"))?;
        command
            .env("PAPEREAD_PORT", port.to_string())
            .env("PAPEREAD_DATA", &data_dir)
            .env("PAPEREAD_TOKEN", &token)
            // 研究 agent 调 /internal/research/* 的共享凭据：Python 与 agent
            // 必须一致；缺失时内部接口只对本机放行，不能让同网段直接读写项目。
            .env("PAPEREAD_INTERNAL_TOKEN", &token)
            // 局域网开放：手机扫「设置 → 设备同步」的二维码后要能连上这台电脑。
            // 所有 /api 请求仍要求随机 token（二维码里带的那个），同网段设备拿不到 token。
            .env("PAPEREAD_HOST", "0.0.0.0")
            .env("PYTHONUTF8", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(stderr));
        // Full package resources are independent of the user's library.
        // Use the same parent as the resolved sidecar executable.
        if let Some(resource_dir) = executable.parent().and_then(|dir| dir.parent()) {
            let bundled = resource_dir.join("offline-dependencies");
            if bundled.join("bundle-manifest.json").is_file() {
                command.env("PAPEREAD_BUNDLED_DEPS", bundled);
            }
        }
        // Official submission is server-side only. Never inherit legacy embedded credentials.
        command.env_remove("PAPEREAD_FEEDBACK_TOKEN");
        command.env_remove("PAPEREAD_FEEDBACK_RELAY_TOKEN");
        if let Some((agent_port, agent_token)) = agent {
            command
                .env("PAPEREAD_AGENT_PORT", agent_port.to_string())
                .env("PAPEREAD_AGENT_TOKEN", agent_token);
        }
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);

        let child = command
            .spawn()
            .map_err(|error| format!("启动 sidecar 失败：{error}"))?;
        let job = assign_job(&child);
        let mut sidecar = Self {
            child,
            port,
            token,
            #[cfg(windows)]
            job,
        };

        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let last_error = match api::health(port, &sidecar.token) {
                Ok(value) if value["ok"].as_bool() == Some(true) => {
                    paths::log_line(app, "sidecar ready");
                    return Ok(sidecar);
                }
                Ok(value) => format!("health 异常：{value}"),
                Err(error) => error,
            };
            if Instant::now() >= deadline {
                sidecar.stop();
                return Err(format!("sidecar 启动超时：{last_error}"));
            }
            // 50ms 一探：启动耗时主要在 Python 侧，别把就绪检测再拖长。
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    pub fn stop(&mut self) {
        #[cfg(windows)]
        if let Some(raw) = self.job.take() {
            unsafe {
                let _ = CloseHandle(HANDLE(raw as *mut core::ffi::c_void));
            }
        }
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        self.stop();
    }
}

fn free_port() -> Result<u16, String> {
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|error| format!("找不到空闲端口：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("读取端口失败：{error}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// 主窗口来自 `http://127.0.0.1:<port>`，而 localStorage 按「协议 + 主机 + 端口」
/// 隔离。端口每次随机会让模型配置等设置落到新的命名空间，表现为升级/重启后
/// 设置全部丢失，所以优先用固定端口，被占用时顺着往后找几个。
const PREFERRED_PORT: u16 = 17321;

fn port_available(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

fn stable_port() -> Result<u16, String> {
    if let Some(raw) = paths::var("PAPEREAD_PORT") {
        if let Ok(port) = raw.trim().parse::<u16>() {
            if port > 0 && port_available(port) {
                return Ok(port);
            }
        }
    }
    for offset in 0..10 {
        let port = PREFERRED_PORT + offset;
        if port_available(port) {
            return Ok(port);
        }
    }
    free_port()
}

fn random_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(windows)]
fn assign_job(child: &Child) -> Option<isize> {
    unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .is_err()
        {
            let _ = CloseHandle(job);
            return None;
        }
        let process = HANDLE(child.as_raw_handle() as *mut core::ffi::c_void);
        if AssignProcessToJobObject(job, process).is_err() {
            let _ = CloseHandle(job);
            return None;
        }
        Some(job.0 as isize)
    }
}

#[cfg(not(windows))]
fn assign_job(_child: &Child) -> Option<isize> {
    None
}
