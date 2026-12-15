import { setupRemote, serve } from './reference.mjs'
import { setupOwn } from './own.mjs'

import { runTrials } from './workload.mjs'

if (process.argv[2] === 'serve') await serve()
else await runTrials(setupOwn, setupRemote)
