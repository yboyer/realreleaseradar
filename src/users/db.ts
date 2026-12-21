import path from 'node:path'

import config from '../config.ts'
import openStore from '../storage.ts'

if (config.TOKEN_ENCRYPTION_KEY === config.ADMIN_KEY) {
  throw new Error('TOKEN_ENCRYPTION_KEY must differ from ADMIN_KEY.')
}

export default openStore(path.join(import.meta.dirname, 'dbs'), config.TOKEN_ENCRYPTION_KEY)
