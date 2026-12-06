import path from 'node:path'

import openStore from '../storage.ts'

export default openStore(path.join(import.meta.dirname, 'dbs'))
