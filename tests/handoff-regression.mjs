import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const __dirname = fileURLToPath(new URL('.', import.meta.url))
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const resolve = Module._resolveFilename
Module._resolveFilename = function(id, ...args) {
  if (id.startsWith('@shared/')) id = path.join(root, 'src/shared', id.slice(8))
  return resolve.call(this, id, ...args)
}
require.extensions['.ts'] = (mod, filename) => {
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText, filename)
}
const {parseTime} = require('../src/shared/time.ts')
const {buildRanges} = require('../src/shared/ranges.ts')
const {parseSrt, replaceInCues, biliSubtitleToCues} = require('../src/main/srt.ts')
for (const s of ['1:2junk','1:-2','1::2','-1分','1分垃圾']) assert.ok(Number.isNaN(parseTime(s)), s)
assert.equal(parseTime('1分30秒'),90)
assert.equal(parseTime('00:01:20,500'),80.5)
const cue = (index,page,start,end) => ({index,page,start,end,text:'abc'})
assert.equal(buildRanges([cue(1,1,100,101),cue(3,2,0,1)],new Set([1,3])).length,2)
const range = buildRanges([cue(1,1,100,101),cue(2,2,0,1),cue(3,2,1,2)],new Set([1,2,3]))[0]
assert.equal(range.start,100)
assert.equal(range.end,2)
assert.equal(parseSrt('1\n00:00:01,000 --> 00:00:02,000\na\n  \n2\n00:00:03,000 --> 00:00:04,000\nb').cues.length,2)
assert.equal(replaceInCues([cue(1,1,0,1)],'abc','$&',false).cues[0].text,'$&')
assert.equal(biliSubtitleToCues({body:[{from:2,to:1,content:'bad'},{from:0,to:1,content:'ok'}]}).length,1)
console.log('handoff regression: passed')
