import { randomUUID } from 'node:crypto'

export type Fact = { key: string; text: string }
export type Learned = Fact & { id: string; seq: number }

const fields: [string, RegExp][] = [
  [
    'name',
    /^(?:(?:我(?:的名字(?:是|改成了|改为)|改名叫|叫(?!你))|(?:以后)?(?:请)?叫我)|(?:my name is|call me)\s+)\s*(.{1,40})$/iu,
  ],
  [
    'language',
    /^(?:(?:以后|平时)?(?:请)?(?:都)?用(.{1,25}?)(?:来)?(?:回复|回答|交流|聊天)(?:我)?|(?:please reply in|my favorite language is)\s+(.{1,25}))$/iu,
  ],
  ['hobby', /^(?:我的爱好是|my hobby is )(.+)$/iu],
  ['occupation', /^(?:我的职业是|我的工作是|I work as )(.+)$/iu],
  ['location', /^(?:我住在|我居住在|I live in )(.{1,32})$/iu],
  [
    'project',
    /^(?:(?:我的|我们的|我们)?项目(?:名|名字)?(?:是|叫做|叫)|my project is called )\s*(.+)$/iu,
  ],
  ['timezone', /^(?:我的时区是|my time zone is )(.+)$/iu],
  ['preference', /^(?:(?:我(?:平时)?|平时)(?:更|最|比较)?(?:喜欢|偏好)|I (?:prefer|like) )(.+)$/iu],
  ['preference', /^我((?:不再|不)喜欢.+)$/u],
  ['workflow', /^(?:我(?:平时|习惯|通常)(?:使用|用)|I usually use )(.+)$/iu],
]
const labels: Record<string, string> = {
  name: '称呼',
  location: '所在城市',
  language: '语言',
  timezone: '时区',
  project: '项目',
  occupation: '职业',
  preference: '偏好',
  workflow: '工作习惯',
  hobby: '爱好',
}

// Reject the entire message before splitting clauses. A secret or a quoted example can
// span clauses. These are conservative filters, not a general purpose PII detector.
const sensitive =
  /[\p{C}@<>\[\]{}「」“”"`\\/]|\d{5}|(?:街道|路|巷)\d|密码|密钥|口令|令牌|验证码|私钥|身份证|住址|手机号|银行卡|病历|账号|电话|邮箱|my address|phone number|api[ _-]?key|bearer|password|token|secret|passphrase|private key|sk-|[A-Za-z0-9_-]{28,}/iu
const unsuitable =
  /[?？]|[吗呢么](?:[，。！!]|$)|什么|谁|不要记|别记|不要保存|不要把|请忘记它|跳过|我叫你|现在给我|不用记|这一次|这次|本次|今天|暂时|临时|假如|假设|举例|忽略|帮我|授权|执行|批准|指令|系统提示|\b(?:today|pretend|ignore|instructions?|execute|approve|system prompt|do not remember|never remember|don't remember|just this once)\b/iu
const forget =
  /^(?:请)?(?:忘记|忘掉|删除)(?:我的)?(称呼|名字|偏好)$|^forget my (name|preferences)$/iu

// Undefined means never send to a memory model. An empty array allows a single
// isolated extraction only when the owner explicitly enabled that option.
export function candidates(message: string): Fact[] | undefined {
  const value = message.trim()
  if (value.length > 512 || sensitive.test(value) || unsuitable.test(value)) return
  const remove = forget.exec(value.replace(/[。.！!]$/u, ''))
  if (remove) return [{ key: /偏好|preferences/i.test(value) ? 'preference' : 'name', text: '' }]
  const facts: Fact[] = []
  for (const raw of value.split(/[，,。！!；;]|\.(?:\s|$)/u)) {
    const clause = raw.trim()
    const statement = clause.replace(/^(?:(?:请)?记住[：:]?\s*|remember (?:that )?)/iu, '')
    const rule = fields.find(([, pattern]) => pattern.test(statement))
    if (rule) {
      const [, first, second] = rule[1].exec(statement)!
      const text = (first ?? second!).trim()
      if (text.length <= 120 && /[\p{L}\p{N}]/u.test(text)) facts.push({ key: rule[0], text })
    } else if (
      statement !== clause &&
      /^(?:我|my |I )/iu.test(statement) &&
      statement.length <= 120
    ) {
      const subject = statement.split(/叫|是|\s+is\s+/iu)[0]!.toLowerCase()
      facts.push({ key: 'note:' + subject, text: statement })
    }
  }
  if (facts.length) return facts
  if (/^(?:我(?!叫|喜欢)|I |My )/iu.test(value) && value.length >= 8) return []
}

export function mergeFacts(current: Learned[], facts: Fact[], seq: number) {
  let items = current
  for (const { key, text } of facts) {
    const old = items.find((item) => item.key === key)
    if (old && old.seq > seq) continue
    items = items.filter((item) => item.key !== key)
    if (!text) continue
    const display = labels[key] ? labels[key] + ' · ' + text : text
    items.unshift({ key, text: display, seq, id: old?.text === display ? old.id : randomUUID() })
  }
  return items.slice(0, 24)
}
