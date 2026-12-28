import { newId, seal, textBytes, unseal } from './syncV2Protocol'

// Domain-separated from sync events and relay chunks; only paired devices with
// the same existing group secret can decrypt a portable package.
const MAGIC = textBytes('PAPEREAD-WORKSPACE-V1\n')
const HEADER = MAGIC.length + 33
const MAX_PLAINTEXT = 18 * 1024 * 1024
export const MAX_WORKSPACE_PACKAGE = MAX_PLAINTEXT + HEADER + 28

export async function sealWorkspacePackage(group: string, key: string, plain: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (!plain.length || plain.length > MAX_PLAINTEXT) throw new Error('工作区传输文件超出大小限制')
  const id = newId()
  const head = textBytes(id + '\n')
  const cipher = await seal(key, 'workspace-transfer-v1:' + group + ':' + id, new Uint8Array(plain))
  const output = new Uint8Array(HEADER + cipher.length)
  output.set(MAGIC); output.set(head, MAGIC.length); output.set(cipher, HEADER)
  return output
}

export async function unsealWorkspacePackage(group: string, key: string, packet: Uint8Array): Promise<ArrayBuffer> {
  if (packet.length <= HEADER + 28 || packet.length > MAX_WORKSPACE_PACKAGE ||
      MAGIC.some((value, i) => packet[i] !== value)) throw new Error('不是有效的 Paperead 工作区加密文件')
  const id = new TextDecoder().decode(packet.slice(MAGIC.length, HEADER - 1))
  if (!/^[a-f0-9]{32}$/.test(id) || packet[HEADER - 1] !== 10) throw new Error('工作区传输文件头无效')
  try {
    return await unseal(key, 'workspace-transfer-v1:' + group + ':' + id, packet.slice(HEADER))
  } catch {
    throw new Error('无法解密：请确认两台设备已加入同一配对组，且文件未损坏')
  }
}
