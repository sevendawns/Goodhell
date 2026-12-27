import avatars from './avatars.json'
import { GroupRoles } from './GroupRoles'
import { Memory } from './Memory'
import { MessageLinks } from './MessageLinks'
import { AgentCenter, ModeSelector, standardControl } from './AgentCenter'
import { Workbench } from './Workbench'
import { ModelSelect } from './ModelSelect'
import { lazy, Suspense, useState, useEffect, useRef } from 'react'
import {
  UserRoundPlus,
  X,
  Check,
  Camera,
  Download,
  ShieldCheck,
  BookOpen,
  Pencil,
  ChevronRight,
  UsersRound,
  ArrowUpRight,
  Power,
  Bell,
  MessageSquare,
  AudioLines,
  RefreshCw,
} from 'lucide-react'
import {
  useUI,
  useTask,
  Actions,
  Empty,
  Privacy,
  SearchBox,
  Layer,
  Avatar,
  PersonRow,
  Picker,
  Photo,
  Toggle,
  api,
  titleOf,
  pretty,
  providers,
  modelLabel,
  modeLabels,
  err,
  upload,
  type Session,
  type Person,
  type Dialog,
  type Room,
} from './lib'

import { Usage } from './Usage'
import { splitQuota, poolName, pct, type Quota } from './quotas'

// Keep the research interface and its styles out of the initial chat window.
const Lab = lazy(() =>
  import('./lab/Lab')
    .then(({ Lab }) => ({ default: Lab }))
    .catch(() => ({
      default: () => (
        <Layer title="研究室">
          <Empty>暂时无法加载研究室。请确认本机服务仍在运行，保存未发出的内容后刷新窗口。</Empty>
        </Layer>
      ),
    })),
)
export function Dialogs({ d }: { d: Dialog }) {
  const { people, data, dismiss } = useUI()
  const r = data.rooms.find(r => r.id === d.room)
  const p = people[d.person || 'me']
  if ((d.room && !r) || (d.person && !p))
    return (
      <Layer title="提示">
        <Empty>内容已不存在</Empty>
      </Layer>
    )
  switch (d.kind) {
    case 'lab':
      return (
        <Suspense
          fallback={
            <Layer title="研究室">
              <Empty>正在打开研究室…</Empty>
            </Layer>
          }
        >
          <Lab room={r} first={d.tab} />
        </Suspense>
      )
    case 'usage':
      return <Usage actor={d.person} />
    case 'agents':
      return <AgentCenter r={r!} person={d.person} first={d.tab} />
    case 'work':
      return <Workbench r={r!} tab={d.tab} post={d.post} />
    case 'roles':
      return <GroupRoles r={r!} first={d.person} />
    case 'edit':
      return <Members r={r!} />
    case 'invite':
    case 'group':
      return <MakeGroup r={r} start={d.person} />
    case 'person':
    case 'me':
      return <PersonForm p={d.kind === 'me' || d.person ? p : undefined} done={d.onPerson} firstTab={d.tab} />
    case 'profile':
      return <Profile p={p} r={r} />
    case 'notes':
    case 'memory':
      return <Memory r={r} person={d.person} post={d.post} firstTab={d.tab} />
    case 'links':
      return <MessageLinks post={d.post!} first={d.tab} />
    case 'notice':
    case 'room':
      return <RoomForm r={r!} onlyNotice={d.kind === 'notice'} />
    case 'image':
      return (
        <div className="viewer" onClick={dismiss}>
          <button title="关闭图片">
            <X />
          </button>
          <Photo src={d.picture!} alt={d.pictureAlt} />
          {d.picture?.startsWith('/files/') && (
            <a
              className="savePicture"
              href={d.picture}
              download={'Goodhell-' + d.picture.slice(7)}
              onClick={e => e.stopPropagation()}
            >
              <Download size={17} />
              保存图片
            </a>
          )}
        </div>
      )
    case 'settings':
      return <SettingsView />
    case 'models':
      return <Models start={d.tab} />
    default:
      return null
  }
}

function Members({ r }: { r: Room }) {
  const { people, dialog, mutate, confirm, toast } = useUI()
  const [q, setQ] = useState('')
  const { run, busy } = useTask()
  async function remove(id: string) {
    if (
      !(await confirm(
        '移出成员？',
        people[id].name + ' 将退出群聊并保留自己的记忆。重新加入后只能看到新消息。',
        '确认移出',
      ))
    )
      return
    await mutate('rooms/leave', { id: r.id, member: id })
    toast('已移出 ' + people[id].name)
  }
  return (
    <Layer title="管理群成员" cls="manageMembers">
      <div className="between">
        <b>
          {r.name} · {r.members.length + 1} 人
        </b>
        <button className="btn primary" onClick={() => dialog({ kind: 'invite', room: r.id })}>
          <UserRoundPlus size={16} /> 添加成员
        </button>
      </div>
      <p className="subtle">加入或退出会发到群里。自然聊天时，大家可以自行接话。</p>
      {r.members.length > 5 && <SearchBox q={q} set={setQ} placeholder="搜索群成员" />}
      {r.members
        .filter(id => people[id].name.toLowerCase().includes(q.trim().toLowerCase()))
        .map(id => (
          <div className="existingMember" key={id}>
            <Avatar v={people[id].avatar} />
            <div>
              <b>{people[id].name}</b>
              <small>{r.admins.includes(id) ? '管理员' : '普通成员'}</small>
            </div>
            <button
              disabled={busy || r.members.length <= 1}
              title={r.members.length <= 1 ? '群内至少保留一位联系人' : '移出' + people[id].name}
              onClick={() => run(() => remove(id))}
              className="btn"
            >
              移出
            </button>
          </div>
        ))}
    </Layer>
  )
}

function MakeGroup({ r, start }: { r?: Room; start?: string }) {
  const { data, people, dialog, dismiss, mutate, navigate, toast } = useUI()
  const [q, setQ] = useState('')
  const [introduce, setIntroduce] = useState(true)
  const [selection, select] = useState<string[]>(start ? [start] : [])
  const members = selection.filter(id => people[id] && !r?.members.includes(id))
  const total = members.length + (r?.members.length ?? 0)
  const [name, setName] = useState(r?.name || '')
  const { run, busy } = useTask()
  const list = data.people.filter(
    p =>
      p.id !== 'me' &&
      !r?.members.includes(p.id) &&
      (p.name + ' ' + p.bio + ' ' + modelLabel(p)).toLowerCase().includes(q.trim().toLowerCase()),
  )
  function choose(id: string) {
    select(m => (m.includes(id) ? m.filter(x => x !== id) : [...m, id]))
  }
  async function save() {
    if (r) {
      await mutate('rooms/invite', { id: r.id, members })
      toast('已邀请 ' + members.length + ' 位新成员')
      dismiss()
    } else {
      const room = await mutate<Room>('rooms', { kind: 'group', name, members, introduce })
      navigate(room.id)
    }
  }
  const add = () =>
    dialog({
      kind: 'person',
      onPerson: id => {
        setQ('')
        select(prev => [...prev, id])
      },
    })
  return (
    <Layer
      title={r ? '添加群成员' : '创建群聊'}
      cls="makeGroup"
      footer={
        <Actions
          submit={() => run(save)}
          text={r ? '确认添加' : '创建群聊'}
          busy={busy}
          disabled={!members.length || !name.trim() || total > 24}
        >
          <span className="limit">{total} / 24 位联系人</span>
        </Actions>
      }
    >
      <div className="chooseLeft">
        <SearchBox q={q} set={setQ} placeholder="搜索联系人" focus />
        <div className="groupLabel">
          {r ? '可添加的联系人' : '联系人'}
          <button className="link" onClick={add}>
            <UserRoundPlus size={16} />
            新建联系人
          </button>
        </div>
        <div className="scroll options">
          {list.map(p => (
            <PersonRow key={p.id} p={p} action={() => choose(p.id)} sub={p.bio || '还没有签名'}>
              <span className={'choice ' + (members.includes(p.id) ? 'checked' : '')}>
                {members.includes(p.id) && <Check size={14} strokeWidth={3} />}
              </span>
            </PersonRow>
          ))}
          {!list.length && (
            <Empty>{r && !q ? '其他联系人都在群里了，可以新建联系人。' : '没有找到联系人'}</Empty>
          )}
        </div>
      </div>
      <div className="chooseRight">
        {r ? (
          <div className="inviteTarget">
            <b>{r.name}</b>
            <small>已有 {r.members.length} 位联系人，原成员保持不变</small>
          </div>
        ) : (
          <label className="field">
            <b>群聊名称</b>
            <input
              value={name}
              placeholder="填写群名称"
              maxLength={36}
              onChange={e => setName(e.target.value)}
            />
          </label>
        )}
        {!r && (
          <div className="introduce">
            <Toggle label="让大家打招呼" on={introduce} toggle={() => setIntroduce(!introduce)} />
            <span>
              建群时让大家自行决定是否打招呼<small>可能消耗订阅或 API 额度</small>
            </span>
          </div>
        )}
        {r && <p className="subtle">加入后会通知群友，大家可以自行回应。外部模型可能消耗额度。</p>}
        <div className="groupLabel">
          {r ? '本次添加' : '已选成员'}（{members.length + (r ? 0 : 1)}）
          {members.length > 0 && (
            <button className="link" onClick={() => select([])}>
              清空选择
            </button>
          )}
        </div>
        <div className="scroll options">
          {!r && (
            <div className="selfRow">
              <Avatar v={people.me.avatar} size={36} />
              {people.me.name}（我）<span className="chip">群主</span>
            </div>
          )}
          {r && !members.length && <Empty>选择想邀请的联系人</Empty>}
          {members
            .filter(id => people[id])
            .map(id => (
              <PersonRow key={id} p={people[id]} action={() => choose(id)}>
                <X size={16} />
              </PersonRow>
            ))}
        </div>
      </div>
    </Layer>
  )
}

function PersonForm({ p, done, firstTab }: { p?: Person; done?: (id: string) => void; firstTab?: string }) {
  const { mutate, dismiss, toast, dialog, data } = useUI()
  const { busy, run } = useTask()
  const me = p?.id === 'me'
  const initial = useRef(p).current
  const preferred = (provider: string): 'native' | 'light' =>
    ['codex', 'agy'].includes(provider) && data.agents.available[data.agents.adapters[provider]]
      ? 'native'
      : 'light'
  const [draft, setDraft] = useState<Omit<Person, 'id'> & { id?: string }>(
    p || {
      name: '',
      avatar: 'n' + (data.people.length % 8) + '新',
      bio: '',
      prompt: '',
      topics: '',
      talk: 58,
      provider: data.models.local9 ? 'local9' : 'local',
      control: { ...standardControl, mode: preferred(data.models.local9 ? 'local9' : 'local') },
      model: '',
    },
  )
  function set<K extends keyof Person>(key: K, v: Person[K]) {
    setDraft(d => ({ ...d, [key]: v }))
  }
  const [pack, pickPack] = useState<keyof typeof avatars>(
    p?.avatar.startsWith('meme') ? 'meme' : p && !p.avatar.startsWith('bot') ? 'classic' : 'bot',
  )
  const pic = useRef<HTMLInputElement>(null)
  const params = draft.provider
  function monogram(name: string) {
    const hash = Array.from(name).reduce((acc, c) => acc + (c.codePointAt(0) || 0), 0) % 8
    return 'n' + hash + (name.match(/[\p{L}\p{N}]/u)?.[0] || '新')
  }
  const [selected, setSelected] = useState(firstTab || 'profile')
  const [who, setWho] = useState('me')
  const onDevice = params === 'local' || params === 'local9'
  async function save() {
    if (!draft.name.trim()) {
      setSelected('profile')
      toast('请先填写名字。')
      return
    }
    if (!onDevice && !draft.model.trim()) {
      setSelected('model')
      toast('请先在「模型与发言」中选择具体型号。')
      return
    }
    const updates = initial
      ? Object.fromEntries(
          Object.entries(draft).filter(([key, v]) => key !== 'setting' && initial[key as keyof Person] !== v),
        )
      : draft
    if (initial && !Object.keys(updates).length) {
      dismiss()
      return
    }
    const result = await mutate<Person>('persons', initial ? { ...updates, id: initial.id } : updates)
    dismiss()
    toast(p ? '已保存' : '已创建联系人「' + result.name + '」')
    if (done) done(result.id)
    else if (!p) dialog({ kind: 'profile', person: result.id })
  }
  return (
    <Layer
      title={me ? '我的资料' : p ? '编辑联系人' : '创建联系人'}
      cls="personForm"
      footer={<Actions submit={() => run(save)} busy={busy} text={p ? '保存' : '创建联系人'} />}
    >
      {!me && (
        <div className="tabs">
          {Object.entries({ profile: '个人资料', ties: '人物关系', model: '模型与发言' }).map(
            ([key, val]) => (
              <button
                key={key}
                className={key === selected ? 'selected' : ''}
                onClick={() => setSelected(key)}
              >
                {val}
              </button>
            ),
          )}
        </div>
      )}
      {selected === 'profile' ? (
        <>
          <div className="identityEdit">
            <button className="bigAvatar" title="上传头像" onClick={() => pic.current?.click()}>
              <Avatar v={draft.avatar} size={66} />
              <Camera size={17} />
            </button>
            <input
              hidden
              ref={pic}
              accept="image/*"
              type="file"
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) run(async () => set('avatar', await upload(f, true)))
              }}
            />
            <div>
              <div className="avatarTabs">
                {(
                  [
                    ['bot', 'AI 伙伴'],
                    ['meme', '表情梗'],
                    ['classic', '经典'],
                  ] as const
                ).map(([k, t]) => (
                  <button key={k} aria-pressed={pack === k} onClick={() => pickPack(k)}>
                    {t}
                  </button>
                ))}
              </div>
              <div className="avatarOptions gallery">
                {avatars[pack].map((title, index) => {
                  const id =
                    pack === 'classic'
                      ? (['ai-gpt', 'ai-gemini'][index] ?? String(index - 2))
                      : pack + (index + 1)
                  return (
                    <button
                      key={id}
                      className={draft.avatar === id ? 'selected' : ''}
                      onClick={() => set('avatar', id)}
                      title={title}
                      aria-label={title}
                    >
                      <Avatar v={id} size={36} />
                    </button>
                  )
                })}
              </div>
              <button className="link" onClick={() => pic.current?.click()}>
                上传自己的头像
              </button>
              <button className="link initialsLink" onClick={() => set('avatar', monogram(draft.name))}>
                使用名字头像
              </button>
            </div>
          </div>
          <label className="field">
            <b>名字</b>
            <input
              autoFocus={!p}
              value={draft.name}
              onChange={e => {
                const name = e.target.value
                setDraft(old => ({
                  ...old,
                  name,
                  avatar: old.avatar.startsWith('n') ? monogram(name) : old.avatar,
                }))
              }}
              maxLength={24}
              placeholder={me ? '大家怎么称呼你？' : '给这位朋友起个名字'}
            />
          </label>
          <label className="field">
            <b>个性签名</b>
            <input
              value={draft.bio}
              onChange={e => set('bio', e.target.value)}
              maxLength={90}
              placeholder="一句话介绍自己"
            />
          </label>
          {!me && (
            <>
              <label className="field">
                <b>
                  初始设定 · 可留空<span>{draft.prompt.length} / 2000</span>
                </b>
                <textarea
                  value={draft.prompt}
                  onChange={e => set('prompt', e.target.value)}
                  maxLength={2000}
                  rows={5}
                  placeholder="比如「对小事好奇，有不同意见就直说。」这是起点，AI 会以自己原本的身份和你相处。"
                />
                <small>成员不能改写这里的原文，可以在后面补充自己的设定。个人成长和记忆会跟随成员。</small>
              </label>
              {p && p.original != null && p.original !== draft.prompt && (
                <details className="agentOriginal">
                  <summary>查看最初设定原文</summary>
                  <p>{p.original || '创建时未填写设定。'}</p>
                </details>
              )}
              {p && (
                <div className="sectionText settingBlock">
                  <h4>成员自己补充的设定</h4>
                  <p>{p.setting || '暂时没有补充。'}</p>
                </div>
              )}
              <label className="field">
                <b>感兴趣的话题</b>
                <input
                  value={draft.topics}
                  onChange={e => set('topics', e.target.value)}
                  placeholder="摄影、旅行、电影，用逗号分隔"
                  maxLength={240}
                />
              </label>
            </>
          )}
        </>
      ) : selected === 'ties' ? (
        <>
          <div className="helpBox">
            填写{draft.name || '这位联系人'}
            对其他人的初始印象，也可以留空。共同在场时会用到。日后产生的新看法保存在「成长记录」里，不会改写这里的文字。
          </div>
          <div className="peopleTabs">
            {data.people
              .filter(x => x.id !== p?.id)
              .map(x => (
                <button key={x.id} onClick={() => setWho(x.id)} className={x.id === who ? 'selected' : ''}>
                  <Avatar v={x.avatar} size={24} />
                  {x.name}
                  {x.id === 'me' ? '（我）' : ''}
                  {draft.ties?.[x.id]?.trim() && <Check size={14} />}
                </button>
              ))}
          </div>
          <label className="field">
            <b>
              {draft.name || '这位联系人'}如何看待{data.people.find(x => x.id === who)?.name}
              <span>{draft.ties?.[who]?.length || 0} / 180</span>
            </b>
            <textarea
              rows={4}
              value={draft.ties?.[who] || ''}
              maxLength={180}
              placeholder="例如，和对方意见不同时，愿意先听听理由。"
              onChange={e => set('ties', { ...draft.ties, [who]: e.target.value })}
            />
            <small>切换头像可以继续填写。清空文字后保存可移除这条关系。</small>
          </label>
        </>
      ) : (
        <>
          <ModelSelect
            provider={params}
            model={draft.model}
            change={(provider, model) =>
              setDraft(old =>
                old.provider === params
                  ? {
                      ...old,
                      provider,
                      model,
                      ...(old.provider !== provider && old.control
                        ? {
                            control: {
                              ...old.control,
                              mode: initial
                                ? Object.hasOwn(data.agents.adapters, provider) &&
                                  !['deepseek', 'anthropic'].includes(provider)
                                  ? old.control.mode
                                  : 'light'
                                : preferred(provider),
                              cents: 0,
                              dailyCents: 0,
                              settleFlash: undefined,
                            },
                          }
                        : {}),
                    }
                  : old,
              )
            }
          />
          <ModeSelector
            provider={params}
            model={draft.model}
            value={draft.control || standardControl}
            onChange={v => set('control', v)}
          />
          <label className="field">
            <b>
              群聊活跃度<span>{draft.talk}%</span>
            </b>
            <input
              type="range"
              min="0"
              max="100"
              value={draft.talk}
              onChange={e => set('talk', +e.target.value)}
            />
            <small className="between">
              <span>只在被点名时说话</span>
              <span>积极参与</span>
            </small>
          </label>
          <p className="subtle">
            全员并行时，活跃度大于 0 就会收到普通消息。成员可以自行调整到 1 至 100。你设为 0
            后，只有你能恢复。限制人数时，活跃度会影响入选机会。
          </p>
        </>
      )}
    </Layer>
  )
}
function Profile({ p, r }: { p: Person; r?: Room }) {
  const { dialog, dismiss, confirm, toast, direct, mutate } = useUI()
  const { busy, run } = useTask()
  async function remove() {
    if (
      await confirm(
        '删除联系人？',
        '该联系人的成长和记忆也会一并删除。只能删除没有关联会话或历史发言的联系人。',
      )
    ) {
      await mutate('persons/remove', { id: p.id })
      toast('联系人已删除')
      dismiss()
    }
  }
  return (
    <Layer
      title="联系人资料"
      cls="profile"
      footer={
        <>
          <button className="link dim" onClick={() => run(remove)} disabled={busy}>
            删除联系人
          </button>
          <span className="spacer" />
          <button className="btn" onClick={() => dialog({ kind: 'group', person: p.id })}>
            一起建群
          </button>
          <button className="btn primary" onClick={() => direct(p.id)}>
            <MessageSquare size={15} />
            私聊
          </button>
        </>
      }
    >
      <div className="profileHead">
        <Avatar v={p.avatar} size={66} />
        <div>
          <h2>{p.name}</h2>
          <p>{p.bio || 'AI 成员'}</p>
        </div>
        <IconButton title="编辑联系人" action={() => dialog({ kind: 'person', person: p.id })} />
      </div>
      <div className="sectionText">
        <h4>初始设定</h4>
        <p>{(p.original ?? p.prompt) || '没有指定性格。以 AI 自己的身份参与聊天。'}</p>
        {p.original != null && p.original !== p.prompt && (
          <>
            <h4>当前指引</h4>
            <p>{p.prompt || '已清空'}</p>
          </>
        )}
      </div>
      <div className="sectionText settingBlock">
        <h4>成员自己补充的设定</h4>
        <p>{p.setting || '暂时没有补充。'}</p>
      </div>
      {p.topics && (
        <div className="tags">
          {p.topics
            .split(/[，、, ]/)
            .filter(Boolean)
            .slice(0, 14)
            .map((v, i) => (
              <span key={i}>{v}</span>
            ))}
        </div>
      )}
      <button className="fieldRow" onClick={() => dialog({ kind: 'person', person: p.id, tab: 'model' })}>
        <AudioLines size={18} />
        <b>模型</b>
        <span title={p.model}>
          <span>{modelLabel(p)}</span> · {p.control?.mode === 'native' ? '原生' : '轻量'}
        </span>
        <ChevronRight size={16} />
      </button>
      <button
        className="fieldRow"
        onClick={() =>
          dialog({ kind: 'notes', person: p.id, room: r?.members.includes(p.id) ? r.id : undefined })
        }
      >
        <BookOpen size={18} />
        <b>个人记忆与成长</b>
        <ChevronRight size={16} />
      </button>
      {r?.kind === 'group' && r.members.includes(p.id) && (
        <button className="fieldRow" onClick={() => dialog({ kind: 'roles', room: r.id, person: p.id })}>
          <ShieldCheck size={17} />
          <b>管理员与禁言</b>
          <span>
            {r.admins.includes(p.id) ? '管理员' : r.mutes[p.id] > Date.now() ? '禁言中' : '普通成员'}
          </span>
          <ChevronRight size={16} />
        </button>
      )}
    </Layer>
  )
}
function IconButton({ title, action }: { title: string; action: () => void }) {
  return (
    <button className="ico" title={title} onClick={action}>
      <Pencil size={17} />
    </button>
  )
}

function RoomForm({ r, onlyNotice }: { r: Room; onlyNotice: boolean }) {
  const { dialog, dismiss, mutate, toast, people } = useUI()
  const initial = useRef(r).current
  const [name, setName] = useState(r.name),
    [notice, setNotice] = useState(r.notice),
    [pinned, setPinned] = useState(!!r.pinned)
  const [mode, setMode] = useState(r.mode),
    [turns, setTurns] = useState(r.turns),
    [followups, setFollowups] = useState(r.followups),
    [followupOverrides, setOverrides] = useState(r.followupOverrides || {})
  const group = r.kind === 'group'
  const { run, busy } = useTask()
  const submit = async () => {
    const edits = onlyNotice
      ? { notice }
      : { name, notice, pinned, mode, turns, followups, followupOverrides }
    const changes = Object.fromEntries(
      Object.entries(edits).filter(
        ([k, v]) => v !== (k === 'pinned' ? !!initial.pinned : initial[k as keyof Room]),
      ),
    )
    if (changes.notice !== undefined && initial.notice !== r.notice && r.notice !== changes.notice) {
      toast('群公告刚刚有变化，请重新打开后再编辑。')
      return
    }
    if (Object.keys(changes).length) await mutate('rooms/update', { id: r.id, ...changes })
    toast('已保存')
    dismiss()
  }
  return (
    <Layer
      title={onlyNotice ? '群公告' : group ? '群聊设置' : '私聊设置'}
      footer={<Actions busy={busy} submit={() => run(submit)} />}
    >
      {group && !onlyNotice && (
        <>
          <label className="field">
            <b>群聊名称</b>
            <input value={name} onChange={e => setName(e.target.value)} maxLength={36} />
          </label>
          <button className="fieldRow" onClick={() => dialog({ kind: 'edit', room: r.id })}>
            <UsersRound size={17} />
            <b>管理群成员</b>
            <span>{r.members.length + 1} 人</span>
            <ChevronRight size={15} />
          </button>
          <button className="fieldRow" onClick={() => dialog({ kind: 'roles', room: r.id })}>
            <ShieldCheck size={17} />
            <b>管理员与禁言</b>
            <span>{r.admins.length} 位管理员</span>
            <ChevronRight size={15} />
          </button>
        </>
      )}
      {group && (
        <label className="field">
          <b>
            群公告<span>{notice.length} / 700</span>
          </b>
          <textarea
            rows={onlyNotice ? 9 : 3}
            maxLength={700}
            value={notice}
            onChange={e => setNotice(e.target.value)}
            placeholder="在这里写下大家都要知道的事"
          />
          {onlyNotice && <small>修改会通知群成员。自然聊天时，他们能自行决定是否回应。</small>}
        </label>
      )}
      {!onlyNotice && (
        <>
          {!group && (
            <div className="profileHead">
              <Avatar v={people[r.members[0]].avatar} />
              <h3>{titleOf(r, people)}</h3>
              <Privacy />
            </div>
          )}
          <div className="field">
            <b>回复方式</b>
            <Picker
              label="回复方式"
              value={mode}
              onChange={v => setMode(v as Room['mode'])}
              options={group ? modeLabels : { natural: '自然聊天', pause: '暂停回复' }}
            />
            <small>
              {mode === 'pause'
                ? '仅在你手动邀请时发言。'
                : mode === 'mention'
                  ? '只有被 @ 或被引用的成员会接话。'
                  : group
                    ? followups
                      ? '成员并行参与讨论。被 @ 或引用的人通常反应更快。'
                      : '每人最多参与第一轮。其他人也可以看到并回应 @ 消息。'
                    : '收到你的私信后可以连续发几条。'}
            </small>
          </div>
          {group && (
            <div className="field">
              <div className="conversationOptions">
                <label className="field">
                  <b>每轮参与人数</b>
                  <Picker
                    label="每轮参与人数"
                    value={String(turns)}
                    onChange={v => setTurns(Number(v))}
                    options={{
                      0: '全员并行',
                      ...Object.fromEntries(
                        Array.from({ length: Math.max(r.members.length - 1, turns) }, (_, i) => [
                          i + 1,
                          '最多 ' + (i + 1) + ' 位',
                        ]),
                      ),
                    }}
                  />
                </label>
                <label className="field">
                  <b>自动接话</b>
                  <Picker
                    label="自动接话"
                    value={String(followups)}
                    onChange={v => setFollowups(Number(v))}
                    disabled={mode !== 'natural'}
                    options={{
                      0: '关闭',
                      ...Object.fromEntries(
                        Array.from({ length: 10 }, (_, i) => [i + 1, '每位最多 ' + (i + 1) + ' 次']),
                      ),
                    }}
                  />
                </label>
              </div>
              <small>
                {mode !== 'natural'
                  ? '切换到自然聊天后才会自动接话。'
                  : followups
                    ? '每人独立计数，首次回应和连续气泡不另计。你发新消息或邀请后重新计算。接话和发送前复核可能消耗订阅或 API 额度。'
                    : '关闭后，群友的发言不会自动触发接话。空闲行动可在工作台单独调整。'}
              </small>
              {mode === 'natural' && followups > 0 && (
                <details className="followMembers">
                  <summary>
                    按成员设置
                    {Object.keys(followupOverrides).length > 0
                      ? ' · 已单独设置 ' + Object.keys(followupOverrides).length + ' 人'
                      : ''}
                  </summary>
                  {r.members.map(id => (
                    <label key={id}>
                      <Avatar v={people[id].avatar} size={26} />
                      <span>{people[id].name}</span>
                      <Picker
                        label={people[id].name + ' 的接话次数'}
                        value={String(followupOverrides[id] ?? 'default')}
                        onChange={v =>
                          setOverrides(prev => {
                            const next = { ...prev }
                            if (v === 'default') delete next[id]
                            else next[id] = Number(v)
                            return next
                          })
                        }
                        options={{
                          default: '跟随群设置（' + followups + ' 次）',
                          0: '不自动接话',
                          ...Object.fromEntries(
                            Array.from({ length: 10 }, (_, i) => [i + 1, '最多 ' + (i + 1) + ' 次']),
                          ),
                        }}
                      />
                    </label>
                  ))}
                </details>
              )}
            </div>
          )}
          <div className="fieldRow">
            <b>置顶会话</b>
            <Toggle on={pinned} toggle={() => setPinned(!pinned)} label="置顶会话" />
          </div>
        </>
      )}
    </Layer>
  )
}
function Models({ start }: { start?: string }) {
  const [tab, setTab] = useState(start || 'codex')
  const { data, mutate, toast } = useUI()
  const [limit, setLimit] = useState(data.models.limit)
  const count = data.models.counts.reduce((n, row) => n + row.total, 0)
  const { busy, run } = useTask()
  return (
    <Layer title="模型连接" cls="models">
      <div className="modelNav">
        {Object.entries(providers).map(([k, v]) => (
          <button key={k} className={k === tab ? 'selected' : ''} onClick={() => setTab(k)}>
            {v}
          </button>
        ))}
      </div>
      <div className="modelBody">
        <h3>{providers[tab]}</h3>
        <Connection tab={tab} key={tab} />
        <div className="modelLimit">
          <div className="between">
            <h4>每日外部发言请求上限</h4>
            <small>今日已用 {count} 次</small>
          </div>
          <div className="buttons">
            <input
              type="number"
              value={limit}
              min={0}
              max={10000}
              onChange={e => setLimit(Number(e.target.value))}
            />
            <button
              className="btn"
              disabled={busy || limit === data.models.limit}
              onClick={() =>
                run(async () => {
                  await mutate('models/limit', { limit })
                  toast('已更新次数上限')
                })
              }
            >
              更新
            </button>
          </div>
          <p>
            订阅和普通 API 请求合计，失败也可能计入。研究室的付费 API
            单独按费用控制，不占这里的次数。空闲行动同时受工作台的总额度限制。设为 0
            可暂停所有外部发言，不影响本机模型。实际费用以服务商账单为准。
          </p>
        </div>
      </div>
    </Layer>
  )
}
function SubscriptionQuota({ tab }: { tab: string }) {
  const [rev, setRev] = useState(0)
  const [state, setState] = useState<Quota>()
  const groups = state ? Object.entries(splitQuota(tab, state)) : []
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setState(undefined)
    setError('')
    api('models/quota', { provider: tab, cached: rev === 0 })
      .then(result => {
        if (live) setState(result)
      })
      .catch(e => {
        if (live) setError(err(e))
      })
    return () => {
      live = false
    }
  }, [tab, rev])
  return (
    <div className="quota">
      <div className="between">
        <b>
          {state
            ? groups.every(([, g]) => g.blocked)
              ? '订阅额度已用完'
              : '已连接 · 订阅剩余额度'
            : error
              ? '无法确认订阅'
              : '正在读取订阅额度…'}
        </b>
        <button className="link" disabled={!state && !error} onClick={() => setRev(n => n + 1)}>
          <RefreshCw size={13} />
          刷新
        </button>
      </div>
      {error && <p>{error}</p>}
      {groups.map(([key, group]) => (
        <section key={key} className={'subscriptionPool ' + key}>
          {tab === 'agy' && (
            <strong>
              {poolName(key)}
              {key === 'agyClaude' ? ' · 第三方模型共享' : ''}
              {group.blocked ? ' · 已用完' : ''}
            </strong>
          )}
          {group.windows.map((w, i) => (
            <div className="quotaRow" key={i}>
              <span>
                {w.minutes === 10080
                  ? '每周'
                  : w.minutes === 300
                    ? '5 小时'
                    : w.minutes
                      ? w.minutes + ' 分钟'
                      : '当前周期'}
              </span>
              <progress
                aria-label={poolName(key) + (w.minutes === 10080 ? '周额度' : '当前周期额度')}
                value={w.remaining}
                max="100"
              />
              <b>{pct(w.remaining)}</b>
              {w.reset && <small>{pretty(w.reset, true)} 重置</small>}
            </div>
          ))}
        </section>
      ))}
      {tab === 'agy' && state && !state.groups?.claude && <p>官方客户端暂未返回 Claude 的订阅额度。</p>}
    </div>
  )
}
function Connection({ tab }: { tab: string }) {
  const { data, mutate, toast, confirm, dialog } = useUI()
  const { busy, run } = useTask()
  const [key, setKey] = useState('')
  const [base, setBase] = useState(data.models.base)
  const [session, setSession] = useState<Session>()
  const [list, setList] = useState<{ id: string; name: string }[]>()
  const custom = tab === 'custom',
    gpt = tab === 'chatgpt',
    agy = tab === 'agy',
    codex = tab === 'codex',
    local = tab === 'local' || tab === 'local9'
  const connected = codex
    ? data.models.codex
    : gpt
      ? session?.sharing
      : agy
        ? data.models.agy
        : local
          ? tab === 'local9'
            ? data.models.local9
            : data.models.local
          : data.models.keys[tab] || (custom && data.models.base)
  useEffect(() => {
    if (gpt && data.models.siwc)
      api('auth', { action: 'status' })
        .then(setSession)
        .catch(e => toast(err(e)))
  }, [])
  const load = () =>
    run(async () => {
      setList(undefined)
      const items = await api('models/list', { provider: tab })
      setList(items)
      if (items.length) toast('已读取 ' + items.length + ' 个模型')
    })
  const auth = async (action: string) => {
    const next = await api<Session>('auth', { action })
    setSession(next)
    window.dispatchEvent(new Event('weizuo:models'))
    setList(undefined)
    if (next.sharing) toast('已获准使用 ChatGPT 套餐')
  }
  const save = async (remove = false) => {
    if (
      remove &&
      !(await confirm('移除连接？', '清除该服务的本机授权配置，聊天历史与联系人都保留。', '移除'))
    )
      return
    await mutate('models/save', { provider: tab, key, base, remove })
    window.dispatchEvent(new Event('weizuo:models'))
    setKey('')
    setList(undefined)
    if (remove) setBase('')
    toast(remove ? '已移除连接' : '已保存连接')
  }
  return (
    <div className="connection">
      {local ? (
        <>
          <div className="status">
            <i className={connected ? 'green' : ''} />
            {connected ? '本机模型已就绪' : '缺少模型文件'}
          </div>
          <p>
            使用 {tab === 'local9' ? 'Qwen3.5-9B' : 'Qwen3-4B-Instruct-2507'}{' '}
            在这台电脑生成文字。首次发言时加载，空闲 5 分钟后释放显存。
          </p>
        </>
      ) : codex ? (
        <>
          <div className="status">
            <i className={connected ? 'green' : ''} />
            {connected ? '检测到本机 Codex CLI' : '未找到官方 Codex CLI'}
          </div>
          <p>
            使用 Codex 当前登录的 ChatGPT
            订阅。日常聊天使用临时会话，研究室可在授权范围内续用研究会话。额度不足时停止，不会改用 API。
          </p>
          <p>需要更换订阅账户时，请在官方客户端登录。</p>
        </>
      ) : gpt && !data.models.siwc ? (
        <p>
          独立授权是另行安装的非商用组件。使用本机 Codex 订阅无需安装此组件。详见
          <a
            href="https://github.com/sevendawns/Goodhell/blob/main/docs/providers.md"
            target="_blank"
            rel="noreferrer"
            className="link"
          >
            模型接入说明
          </a>
          。
        </p>
      ) : gpt ? (
        <>
          <p>在浏览器中授权 Goodhell 使用你的 ChatGPT 套餐。不会读取 ChatGPT 的历史对话或记忆。</p>
          {session?.status === 'connected' && (
            <div className="status">
              <i className={connected ? 'green' : ''} />
              {session.name} · {connected ? '使用 ChatGPT 套餐' : '登录成功，尚未授权用量'}
            </div>
          )}
          <div className="buttons">
            {!connected && (
              <button
                className="btn primary"
                disabled={busy}
                onClick={() => run(() => auth(session?.status === 'connected' ? 'enable' : 'login'))}
              >
                {busy
                  ? '请在浏览器中继续…'
                  : session?.status === 'connected'
                    ? '授权套餐用量'
                    : '使用 ChatGPT 登录'}
              </button>
            )}
            {busy && (
              <button className="link" onClick={() => auth('cancel').catch(e => toast(err(e)))}>
                取消
              </button>
            )}
            {session?.status === 'connected' && (
              <button className="btn" disabled={busy} onClick={() => run(() => auth('disconnect'))}>
                退出登录
              </button>
            )}
            <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer" className="link">
              管理用量 <ArrowUpRight size={14} />
            </a>
          </div>
        </>
      ) : agy ? (
        <>
          <div className="status">
            <i className={connected ? 'green' : ''} />
            {connected ? '检测到官方 Antigravity CLI' : '未找到官方 CLI'}
          </div>
          <p>
            使用本机 Antigravity 订阅连接 Gemini 和 Claude，型号以账号目录为准。两组额度分别计算，额外 AI
            积分已关闭。额度不足时停止，不会自动切换到 API。官方客户端可能保留会话记录。
          </p>
        </>
      ) : (
        <>
          {custom && (
            <label className="field">
              <b>OpenAI 兼容接口地址</b>
              <input
                value={base}
                onChange={e => setBase(e.target.value)}
                placeholder="例如 http://127.0.0.1:11434/v1"
              />
            </label>
          )}
          <label className="field">
            <b>
              API Key <span>{data.models.keys[tab] ? '已保存在本机' : '未设置'}</span>
            </b>
            <input
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              placeholder={
                data.models.keys[tab] ? '输入新密钥替换原密钥' : custom ? '本机免密服务可留空' : '粘贴密钥'
              }
              value={key}
              onChange={e => setKey(e.target.value)}
            />
          </label>
          <p>
            密钥由 Windows 当前账户加密保存，使用会消耗对应服务的额度。
            {custom ? '更改地址时会清空旧密钥。' : ''}
          </p>
          <div className="buttons">
            <button
              className="btn primary"
              disabled={busy || (!key && !custom)}
              onClick={() => run(() => save())}
            >
              保存连接
            </button>
            {connected && (
              <button className="link dim" disabled={busy} onClick={() => run(() => save(true))}>
                移除
              </button>
            )}
          </div>
        </>
      )}
      {connected && (codex || agy) && <SubscriptionQuota tab={tab} />}
      {connected && !local && (
        <div className="testConnect">
          <button className="link" onClick={load} disabled={busy}>
            <RefreshCw size={14} />
            读取可用模型
          </button>
          {list && (
            <div className="modelChoices">
              {list.length
                ? list.map(x => (
                    <code title={x.id} key={x.id}>
                      {x.id}
                    </code>
                  ))
                : '没有可用模型'}
            </div>
          )}
        </div>
      )}
      <div className="assigned">
        <b>正在使用此连接</b>
        <div className="peopleTabs">
          {data.people
            .filter(p => p.id !== 'me' && p.provider === tab)
            .map(p => (
              <button key={p.id} onClick={() => dialog({ kind: 'person', person: p.id, tab: 'model' })}>
                <Avatar v={p.avatar} size={22} />
                {p.name}
              </button>
            ))}
        </div>
        <p>点击上方成员，或右键群成员选「切换模型」，可以更换厂商、连接方式和具体型号。</p>
      </div>
    </div>
  )
}
function SettingsView() {
  const { dialog, confirm, people, toast, data, mutate } = useUI()
  const { run } = useTask()
  const [key, set] = useState(localStorage.getItem('sendKey') || 'enter')
  async function quit() {
    if (
      await confirm('退出 Goodhell？', '将停止本机服务和正在生成的回复。已发送的消息仍保存在本机。', '退出')
    ) {
      try {
        await api('quit', {})
        window.close()
        document.getElementById('root')!.textContent = 'Goodhell 已退出，可以关闭此窗口。'
      } catch (e) {
        toast(err(e))
      }
    }
  }
  return (
    <Layer title="设置">
      <div className="profileHead">
        <Avatar v={people.me.avatar} size={54} />
        <div>
          <h3>{people.me.name}</h3>
          <p>{people.me.bio}</p>
        </div>
        <IconButton title="编辑我的资料" action={() => dialog({ kind: 'me' })} />
      </div>
      <button className="fieldRow" onClick={() => dialog({ kind: 'models' })}>
        <AudioLines size={19} />
        <b>模型连接</b>
        <span>本机、订阅与 API</span>
        <ChevronRight size={16} />
      </button>
      <div className="fieldRow">
        <MessageSquare size={17} />
        <b>发送快捷键</b>
        <Picker
          value={key}
          options={{ enter: 'Enter', ctrl: 'Ctrl + Enter' }}
          onChange={v => {
            localStorage.setItem('sendKey', v)
            set(v)
          }}
        />
      </div>
      {data.taskbar?.available && (
        <div className="fieldRow">
          <Bell size={17} />
          <b>任务栏闪烁提醒</b>
          <span>窗口在后台时</span>
          <Toggle
            label="任务栏闪烁提醒"
            on={data.taskbar.enabled}
            toggle={() =>
              run(async () => {
                await mutate('settings/taskbar', { enabled: !data.taskbar.enabled })
              })
            }
          />
        </div>
      )}
      <div className="sectionText">
        <h4>本机数据</h4>
        <p>
          聊天记录、成员、记忆和研究记录存放在 Goodhell 的 data
          目录。个人记忆跟着成员走。成员会按话题回忆自己经历过的讨论，不限日期。私人往来只供亲历者参考，其他成员无法检索。明确要求保密或不记录的内容不参与跨会话回忆。标为「仅私聊」的笔记不会随之转入群聊。接入外部服务时，该成员可见的上下文会发送至所选服务。发送的新图片会交给本会话的
          AI 处理。成员可在本机生成表情、示意图和图表。未共享的旧图需手动重发，私聊图片不会带进群聊。
          关闭桌面窗口时可选择「后台运行」或「彻底退出」。后台运行时，群聊、空闲行动和研究仍可能消耗额度。
          点击任务栏右侧的 Goodhell 图标可以返回。单独关闭浏览器标签页会保留本机服务。
        </p>
      </div>
      <div className="between">
        <small>Goodhell · 个人版 1.0.0</small>
        <button className="btn" onClick={quit}>
          <Power size={16} />
          退出 Goodhell
        </button>
      </div>
    </Layer>
  )
}
