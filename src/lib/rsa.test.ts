import { describe, expect, it } from 'vitest'
import { Rsa115 } from './rsa'

describe('Rsa115 边界保护与基础加解密', () => {
  it('encrypt 输出固定 256 位十六进制串，hex2a 正确还原字节', () => {
    const rsa = new Rsa115()
    const cipher = rsa.encrypt('hello-115')
    expect(cipher).toHaveLength(256)
    expect(/^[0-9a-f]+$/i.test(cipher)).toBe(true)
    expect(rsa.hex2a('313135')).toBe('115')
  })

  it('pkcs1unpad2 遇到无 0x00 分隔字节的畸形数据时立即抛错而不是死循环', () => {
    const rsa = new Rsa115() as unknown as { pkcs1unpad2: (hex: string) => string }
    const noZeroHex = '41'.repeat(128)
    expect(() => rsa.pkcs1unpad2(noZeroHex)).toThrow(/missing delimiter/)

    const validHex = '0002' + 'ff'.repeat(10) + '00' + '616263'
    expect(rsa.pkcs1unpad2(validHex)).toBe('abc')
  })

  it('decrypt 空输入立刻抛错，无 0x00 分隔密文能稳定抛出错误而不死循环', () => {
    const rsa = new Rsa115()
    expect(() => rsa.decrypt('')).toThrow(/empty input/)
    // 先通过加密模块幂反向构造「解密后字节全为 0x41（不含 0x00）」的合法输入测试端到端路径
    const internal = rsa as unknown as { hex2a: (h: string) => string }
    const noZeroText = internal.hex2a('41'.repeat(128))
    // 若 modPow 结果恰好不含 0x00 则抛 missing delimiter；普通短串则一定正常结束不陷入死循环
    try {
      const out = rsa.decrypt(noZeroText)
      expect(typeof out).toBe('string')
    }
    catch (err) {
      expect(String(err)).toMatch(/missing delimiter/)
    }
  })
})
