import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

type TokenField = 'access_token' | 'refresh_token' | 'key_check'

export function tokenCipher(secret: string) {
  if (!/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error('TOKEN_ENCRYPTION_KEY must contain 64 hexadecimal characters.')
  }
  const key = Buffer.from(secret, 'hex')
  return {
    encrypt(id: string, field: TokenField, value: string | null) {
      if (value === null) return null
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(JSON.stringify([id, field])))
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64')
    },
    decrypt(id: string, field: TokenField, value: string | null) {
      if (value === null) return null
      const data = Buffer.from(value, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), {
        authTagLength: 16,
      })
      decipher.setAAD(Buffer.from(JSON.stringify([id, field])))
      decipher.setAuthTag(data.subarray(12, 28))
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
    },
  }
}

export type TokenCipher = ReturnType<typeof tokenCipher>
