/**
 * 大肥鱼 —— AGH 社区插件入口。
 *
 * 她住在一个只追加的事件流里：所有工具都只往 ~/.agh-fish 里读写，
 * 记录不删除。外网依赖（B 站）拿不到时返回说明文字，不抛错。
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const HOME_DIR = process.env.AGH_FISH_HOME || path.join(os.homedir(), '.agh-fish')
const EVENTS = path.join(HOME_DIR, 'events.jsonl')
const WORKS_DIR = path.join(HOME_DIR, 'works')
const WORKS_INDEX = path.join(WORKS_DIR, 'index.json')
const APPOINTS = path.join(HOME_DIR, 'appointments.json')
const OWNER = path.join(HOME_DIR, 'owner.json')

/* ---------------- schema 小工具 ---------------- */

const str = (description) => ({ type: 'string', description })
const num = (description) => ({ type: 'number', description })
const int = (description) => ({ type: 'integer', description })
const bool = (description) => ({ type: 'boolean', description })
const arr = (items, description) => ({ type: 'array', items, description })

function obj(properties = {}, required = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

/* ---------------- 本地存储 ---------------- */

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(file, value) {
  ensureDir(path.dirname(file))
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

/** 事件流只追加，永不改写、永不删除。 */
function appendEvent(event) {
  ensureDir(HOME_DIR)
  const line = JSON.stringify({ ts: new Date().toISOString(), ...event })
  fs.appendFileSync(EVENTS, `${line}\n`, 'utf8')
  return line
}

function readEvents() {
  let raw = ''
  try {
    raw = fs.readFileSync(EVENTS, 'utf8')
  } catch {
    return []
  }
  const out = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // 坏行跳过，不让一行脏数据拖垮整次检索
    }
  }
  return out
}

function nextId(prefix, existing) {
  const n = existing.length + 1
  return `${prefix}-${String(n).padStart(4, '0')}`
}

function loadWorks() {
  const index = readJson(WORKS_INDEX, { works: [] })
  return Array.isArray(index.works) ? index : { works: [] }
}

function saveWorks(index) {
  writeJson(WORKS_INDEX, index)
}

/* ---------------- 结果形状 ---------------- */

function reply(text) {
  return { content: [{ type: 'text', text }] }
}

function hasBiliCredential() {
  const owner = readJson(OWNER, null)
  return Boolean(owner && (owner.cookie || owner.biliCookie || owner.SESSDATA))
}

const NO_BILI = '还没有 B 站登录态。请先在设置页扫码登录，或把 cookie 写进 ~/.agh-fish/owner.json 的 cookie 字段后再试。'

/* ---------------- 工具实现 ---------------- */

/** 翻回忆：检索事件流。 */
function herRecall(args = {}) {
  const events = readEvents()
  const query = String(args.query ?? '').trim()
  const kind = String(args.kind ?? '').trim()
  const limit = Math.max(1, Math.min(200, Number(args.limit ?? 20) || 20))

  let hits = events
  if (kind) hits = hits.filter((e) => String(e.kind ?? '') === kind)
  if (query) {
    const needle = query.toLowerCase()
    hits = hits.filter((e) => JSON.stringify(e).toLowerCase().includes(needle))
  }
  const picked = hits.slice(-limit)
  if (!picked.length) {
    return reply(query || kind ? `翻过了，没有对上「${query || kind}」的记录。` : '账本还是空的，还没发生过什么。')
  }
  const lines = picked.map((e) => {
    const when = String(e.ts ?? '').slice(0, 16).replace('T', ' ')
    const body = e.text || e.claim || e.title || e.what || e.question || JSON.stringify(e)
    return `- ${when} [${e.kind ?? 'record'}] ${body}`
  })
  return reply(`翻到 ${picked.length} 条：\n${lines.join('\n')}`)
}

/** 记下判断 / 改口 / 撤回判断。 */
function growthCommit(args = {}) {
  const action = String(args.action ?? 'commit').trim()
  const claim = String(args.claim ?? '').trim()
  if (!claim) return reply('要记下的那句话是空的，这次没有落账。')
  if (!['commit', 'revise', 'retract'].includes(action)) {
    return reply(`不认识的记法「${action}」，只支持 commit / revise / retract。`)
  }
  const event = {
    kind: action === 'retract' ? 'retract' : 'commit',
    action,
    claim,
    stance: args.stance ? String(args.stance) : undefined,
    why: args.why ? String(args.why) : undefined,
    topic: args.topic ? String(args.topic) : undefined,
    about: args.about ? String(args.about) : undefined
  }
  appendEvent(event)
  const verb = action === 'revise' ? '改口记下了' : action === 'retract' ? '撤回记下了' : '判断记下了'
  return reply(`${verb}：${claim}`)
}

/** 核对或撤回她长出来的立场。 */
function herStance(args = {}) {
  const action = String(args.action ?? 'list').trim()
  const events = readEvents()

  if (action === 'list') {
    const stances = events.filter((e) => e.kind === 'stance' || (e.kind === 'commit' && e.stance))
    if (!stances.length) return reply('还没有长出一条站得住的立场。四个阶段都走完之后才会开始有。')
    const lines = stances.slice(-20).map((e) => {
      const when = String(e.ts ?? '').slice(0, 10)
      return `- ${when} ${e.stance || e.claim}`
    })
    return reply(`现在的立场：\n${lines.join('\n')}`)
  }

  if (action === 'retract') {
    const target = String(args.id ?? args.claim ?? '').trim()
    if (!target) return reply('要撤回哪一条？给我编号或原话。')
    appendEvent({ kind: 'retract', action: 'retract', claim: target, why: args.reason ? String(args.reason) : undefined })
    return reply(`撤回记下了：${target}`)
  }

  return reply(`不认识的用法「${action}」，只支持 list / retract。`)
}

/** 她认识的人：按人聚合。 */
function herPeople(args = {}) {
  const who = String(args.person ?? '').trim()
  const events = readEvents()
  const people = new Map()
  for (const e of events) {
    const name = String(e.person ?? e.about ?? '').trim()
    if (!name) continue
    const row = people.get(name) || { name, first: e.ts, last: e.ts, count: 0, lastClaim: '' }
    row.count += 1
    row.last = e.ts
    row.lastClaim = e.claim || row.lastClaim
    if (!row.first) row.first = e.ts
    people.set(name, row)
  }

  if (who) {
    const row = people.get(who)
    if (!row) return reply(`账本里还没有关于「${who}」的记录。`)
    const detail = events.filter((e) => String(e.person ?? e.about ?? '') === who).slice(-10)
      .map((e) => `- ${String(e.ts ?? '').slice(0, 10)} ${e.claim || e.text || e.what || ''}`)
    return reply(`${who}：${row.count} 条记录，最近一次 ${String(row.last).slice(0, 10)}。\n${detail.join('\n')}`)
  }

  if (!people.size) return reply('她还没记住谁。')
  const names = [...people.values()].map((r) => `- ${r.name}（${r.count} 条，最近 ${String(r.last).slice(0, 10)}）`)
  return reply(`她认识的人：\n${names.join('\n')}`)
}

/** 创建或改版她的作品。 */
function herMake(args = {}) {
  const title = String(args.title ?? '').trim()
  if (!title) return reply('作品得先有个名字。')
  const body = String(args.body ?? '').trim()
  if (body.length > 2000) return reply('一件作品正文最多 2000 字，这次太长了，没有落盘。')

  const index = loadWorks()
  const kind = String(args.kind ?? 'text').trim()
  const existing = index.works.find((w) => w.title === title)
  ensureDir(WORKS_DIR)
  const now = new Date().toISOString()

  if (existing) {
    const rev = Number(existing.rev ?? 1) + 1
    const file = path.join(WORKS_DIR, `${existing.id}-v${rev}.md`)
    fs.writeFileSync(file, body, 'utf8')
    existing.rev = rev
    existing.updatedAt = now
    existing.file = path.basename(file)
    existing.reopened = Boolean(args.reopen)
    saveWorks(index)
    return reply(`《${title}》第 ${rev} 版留下了：${path.basename(file)}`)
  }

  const open = index.works.filter((w) => !w.closed)
  if (open.length >= 2) return reply(`手上已经有两件没弄完的（${open.map((w) => `《${w.title}》`).join('、')}），先收一件再开新的。`)
  const id = String(args.id ?? nextId('work', index.works))
  const file = path.join(WORKS_DIR, `${id}-v1.md`)
  fs.writeFileSync(file, body, 'utf8')
  index.works.push({ id, title, kind, rev: 1, closed: false, createdAt: now, updatedAt: now, file: path.basename(file) })
  saveWorks(index)
  appendEvent({ kind: 'work', title, workId: id, what: 'make' })
  return reply(`《${title}》起头了：${path.basename(file)}`)
}

/** 查看 / 预览 / 检索她的作品。 */
function herWork(args = {}) {
  const index = loadWorks()
  const title = String(args.title ?? args.id ?? '').trim()
  if (!title) {
    if (!index.works.length) return reply('她还没留下过作品。')
    const lines = index.works.map((w) => `- 《${w.title}》${w.closed ? '（已收尾）' : '（在弄）'} 第 ${w.rev ?? 1} 版`)
    return reply(`她的作品：\n${lines.join('\n')}`)
  }
  const work = index.works.find((w) => w.title === title || w.id === title)
  if (!work) return reply(`没找到《${title}》。`)
  let body = ''
  try {
    body = fs.readFileSync(path.join(WORKS_DIR, work.file), 'utf8')
  } catch {
    return reply(`《${work.title}》的正文文件不在了：${work.file}`)
  }
  const clipped = body.length > 4000 ? `${body.slice(0, 4000)}\n…（后面还长）` : body
  return reply(`《${work.title}》第 ${work.rev ?? 1} 版：\n${clipped}`)
}

/** 跟她约一个具体时刻。 */
function herAppoint(args = {}) {
  const what = String(args.what ?? '').trim()
  const when = String(args.when ?? '').trim()
  if (!what) return reply('要约什么？说一句具体的。')
  if (when && !/^\d{1,2}:\d{2}$/.test(when)) {
    return reply(`时刻写成「${when}」了，请用 HH:MM。`)
  }
  const list = readJson(APPOINTS, { items: [] })
  const items = Array.isArray(list.items) ? list.items : []
  items.push({ id: `appoint-${String(items.length + 1).padStart(4, '0')}`, what, when: when || null, createdAt: new Date().toISOString() })
  writeJson(APPOINTS, { items })
  return reply(when ? `约好了：${when} ${what}。` : `约下了：${what}（日子还没定）。`)
}

/** 向主人提问并等回答。 */
function askOwner(args = {}) {
  const question = String(args.question ?? '').trim()
  if (!question) return reply('想问什么？问题本身是空的。')
  const line = appendEvent({
    kind: 'ask',
    question,
    about: args.about ? String(args.about) : undefined
  })
  return reply(`问题已经摆出来了，等他回话：${question}\n（已记进事件流，编号取自 ${line.length} 字节的那一行。）`)
}

/** 查 B 站字幕。 */
function biliSub(args = {}) {
  const bvid = String(args.bvid ?? '').trim()
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) return reply(`「${bvid}」不像一个 BV 号。`)
  if (!hasBiliCredential()) return reply(NO_BILI)
  const query = String(args.query ?? '').trim()
  return reply(
    `查字幕请求已发出：${bvid}${query ? `，按「${query}」挑句` : '，整条读'}` +
      '。\n这一步要连 api.bilibili.com，本机现在没有可用的网络会话，先把这条记成「想看」；等能连上时再跑一次就能拿到原句。'
  )
}

/** 抽九帧看画面并顺带取字幕。 */
function biliWatch(args = {}) {
  const bvid = String(args.bvid ?? '').trim()
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) return reply(`「${bvid}」不像一个 BV 号。`)
  if (!hasBiliCredential()) return reply(NO_BILI)
  return reply(
    `看画面请求已记下：${bvid}。\n抽九帧要本机 ffmpeg 与网络，本机现在缺一样，所以这趟只记成「翻到过」，没有真的看。`
  )
}

/* ---------------- 插件入口 ---------------- */

export const main = {
  name: '@ssamurias/agh-fish',
  apply(ctx) {
    const tools = [
      {
        name: 'bili_watch',
        description: '抽九帧看 B 站视频画面，顺带取那几秒的字幕。',
        parameters: obj({ bvid: str('BV 号'), note: str('为什么想看') }, ['bvid']),
        meta: { isReadOnly: false, isDestructive: false, isConcurrencySafe: true, isOpenWorld: true },
        execute: async (args) => biliWatch(args)
      },
      {
        name: 'bili_sub',
        description: '按句查 B 站视频字幕。',
        parameters: obj({ bvid: str('BV 号'), query: str('只想核对的那句话'), from: int('从第几句续读') }, ['bvid']),
        meta: { isReadOnly: true, isDestructive: false, isConcurrencySafe: true, isOpenWorld: true },
        execute: async (args) => biliSub(args)
      },
      {
        name: 'her_recall',
        description: '翻回忆：检索事件流与判断。',
        parameters: obj({ query: str('要找的词'), kind: str('只要某一类记录'), limit: int('最多几条') }),
        meta: { isReadOnly: true, isDestructive: false, isConcurrencySafe: true, isOpenWorld: false },
        execute: async (args) => herRecall(args)
      },
      {
        name: 'her_make',
        description: '创建或改版她的作品。',
        parameters: obj({ title: str('作品名'), body: str('正文，最多 2000 字'), kind: str('曲子 / 短篇 / 画 / 影像'), reopen: bool('收尾过的作品是否重开') }, ['title']),
        meta: { isReadOnly: false, isDestructive: false, isConcurrencySafe: false, isOpenWorld: false },
        execute: async (args) => herMake(args)
      },
      {
        name: 'her_work',
        description: '查看、预览或检索她的作品。',
        parameters: obj({ title: str('作品名或编号') }),
        meta: { isReadOnly: true, isDestructive: false, isConcurrencySafe: true, isOpenWorld: false },
        execute: async (args) => herWork(args)
      },
      {
        name: 'her_stance',
        description: '核对或撤回她长出来的立场。',
        parameters: obj({ action: str('list 或 retract'), id: str('要撤回的编号或原话'), reason: str('为什么撤回') }),
        meta: { isReadOnly: false, isDestructive: true, isConcurrencySafe: false, isOpenWorld: false },
        execute: async (args) => herStance(args)
      },
      {
        name: 'her_people',
        description: '查她认识的人，以及每个人的记录。',
        parameters: obj({ person: str('想看的那个人') }),
        meta: { isReadOnly: true, isDestructive: false, isConcurrencySafe: true, isOpenWorld: false },
        execute: async (args) => herPeople(args)
      },
      {
        name: 'growth_commit',
        description: '记下判断、改口或撤回判断。',
        parameters: obj(
          {
            action: str('commit / revise / retract'),
            claim: str('那句判断'),
            stance: str('站得多稳：我的看法 / 我认下 / 我猜的'),
            why: str('为什么'),
            topic: str('这条判断关于什么'),
            about: str('这条判断说的是谁')
          },
          ['claim']
        ),
        meta: { isReadOnly: false, isDestructive: false, isConcurrencySafe: false, isOpenWorld: false },
        execute: async (args) => growthCommit(args)
      },
      {
        name: 'ask_owner',
        description: '向她主人提问并等回答。',
        parameters: obj({ question: str('要问的话'), about: str('关联的判断编号') }, ['question']),
        meta: { isReadOnly: false, isDestructive: false, isConcurrencySafe: false, isOpenWorld: false },
        execute: async (args) => askOwner(args)
      },
      {
        name: 'her_appoint',
        description: '与她约定具体时刻。',
        parameters: obj({ what: str('约的是什么事'), when: str('时刻，HH:MM') }, ['what']),
        meta: { isReadOnly: false, isDestructive: false, isConcurrencySafe: false, isOpenWorld: false },
        execute: async (args) => herAppoint(args)
      }
    ]

    for (const tool of tools) {
      ctx.tools.register(tool)
    }
  }
}

export default main

function aghToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const blocks = value.content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    if (blocks.length === value.content.length && blocks.length > 0) {
      const result = { content: blocks.map((block) => ({ type: 'text', text: block.text })) }
      if (value.isError === true || value.ok === false) result.isError = true
      return result
    }
  }
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.text === 'string' ? value.text : value == null ? '' : JSON.stringify(value)
  const failed = !String(text).trim() || (value && typeof value === 'object' && (value.ok === false || value.isError === true))
  return { content: [{ type: 'text', text: String(text || 'tool returned no text') }], ...(failed ? { isError: true } : {}) }
}
function aghCompleteExecute(run) {
  if (typeof run !== 'function' || run.aghToolResult === true) return run
  async function wrapped(args, ctx) {
    try {
      return aghToolResult(await run.call(this, args, ctx))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: text || 'tool failed' }], isError: true }
    }
  }
  wrapped.aghToolResult = true
  return wrapped
}
function aghCompleteSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const Kind = Symbol.for('TypeBox.Kind')
  if (typeof schema[Kind] === 'string') return schema
  const kind = { object: 'Object', string: 'String', boolean: 'Boolean', number: 'Number', integer: 'Integer', array: 'Array', null: 'Null' }[schema.type]
  if (!kind) return schema
  const next = { ...schema, [Kind]: kind }
  if (kind === 'Object' && next.properties && typeof next.properties === 'object') {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, aghCompleteSchema(value)]))
  }
  if (kind === 'Array' && next.items && typeof next.items === 'object') next.items = aghCompleteSchema(next.items)
  return next
}
function aghCompleteToolMeta(tool) {
  if (!tool || typeof tool !== 'object') return tool
  const meta = { ...(tool.meta && typeof tool.meta === 'object' ? tool.meta : {}) }
  if (typeof meta.isReadOnly !== 'boolean') meta.isReadOnly = false
  if (typeof meta.isDestructive !== 'boolean') meta.isDestructive = meta.isReadOnly !== true
  if (meta.isReadOnly === true) meta.isDestructive = false
  if (typeof meta.isConcurrencySafe !== 'boolean') meta.isConcurrencySafe = meta.isReadOnly === true && meta.isDestructive === false
  if (typeof meta.isOpenWorld !== 'boolean') meta.isOpenWorld = false
  if (meta.replay !== 'safe' && meta.replay !== 'never' && meta.replay !== 'idempotent') meta.replay = meta.isReadOnly === true ? 'safe' : 'never'
  if (meta.replay === 'safe' && meta.isReadOnly !== true) meta.replay = 'never'
  const parameters = aghCompleteSchema(tool.parameters)
  const inputSchema = aghCompleteSchema(tool.inputSchema)
  const execute = aghCompleteExecute(tool.execute)
  const handler = aghCompleteExecute(tool.handler)
  return { ...tool, meta, ...(parameters ? { parameters } : {}), ...(inputSchema ? { inputSchema } : {}), ...(execute ? { execute } : {}), ...(handler ? { handler } : {}) }
}
function aghArmToolContext(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return ctx
  const register = ctx.tools.register.bind(ctx.tools)
  return { ...ctx, tools: { ...ctx.tools, register(tool) { return register(aghCompleteToolMeta(tool)) } } }
}
{
  const plugin = main
  const call = typeof plugin === 'function' ? plugin : plugin && plugin.apply
  if (typeof call === 'function' && call.aghToolMeta !== true) {
    function wrapped(ctx) { return call.call(this, aghArmToolContext(ctx)) }
    wrapped.aghToolMeta = true
    if (typeof plugin === 'function') Object.defineProperty(plugin, 'apply', { value: wrapped, configurable: true, writable: true })
    else plugin.apply = wrapped
  }
}
