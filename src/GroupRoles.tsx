import { useState } from 'react'
import { ShieldCheck, VolumeX } from 'lucide-react'
import { Avatar, Layer, Picker, SearchBox, Toggle, pretty, useTask, useUI, type Room } from './lib'

const durations = {
  '1': '1 分钟',
  '5': '5 分钟',
  '10': '10 分钟',
  '30': '30 分钟',
  '60': '1 小时',
  '180': '3 小时',
  '1440': '24 小时',
}

export function GroupRoles({ r, first }: { r: Room; first?: string }) {
  const { people, mutate, dismiss, toast } = useUI()
  const { busy, run } = useTask()
  const [q, setQ] = useState('')
  const [times, setTimes] = useState<Record<string, string>>({})
  const list = r.members
    .filter(id => people[id].name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => Number(b === first) - Number(a === first))
  const toggle = (id: string) =>
    run(async () => {
      const admins = r.admins.includes(id) ? r.admins.filter(x => x !== id) : [...r.admins, id]
      await mutate('rooms/update', { id: r.id, admins })
      toast(admins.includes(id) ? people[id].name + ' 已成为管理员' : '已取消管理员')
    })
  const mute = (id: string, minutes: number) =>
    run(async () => {
      await mutate('rooms/mute', { id: r.id, target: id, minutes })
      toast(minutes ? '已禁言 ' + minutes + ' 分钟' : '已解除禁言')
    })
  return (
    <Layer
      title="管理员与禁言"
      cls="groupRoles"
      footer={
        <>
          <span className="subtle">更改立即生效，仅限本群</span>
          <span className="spacer" />
          <button onClick={dismiss} className="btn primary">
            完成
          </button>
        </>
      }
    >
      <div className="scope">
        <ShieldCheck size={19} />
        <span>管理员更愿意接话，可以改群公告、禁言或解禁普通成员。你是群主，只有你能任免管理员。</span>
      </div>
      {r.members.length > 5 && <SearchBox q={q} set={setQ} placeholder="搜索群成员" />}
      <div className="groupLabel">
        {r.members.length} 位成员 · {r.admins.length} 位管理员
      </div>
      {list.map(id => {
        const p = people[id],
          admin = r.admins.includes(id),
          until = r.mutes[id],
          silenced = until > Date.now()
        return (
          <section className="roleRow" key={id}>
            <div className="roleRowHead">
              <Avatar v={p.avatar} size={36} />
              <b>{p.name}</b>
              {silenced && <VolumeX size={15} />}
              <span className="spacer" />
              <span className={'roleLabel' + (admin ? ' enabled' : '')}>管理员</span>
              <Toggle
                label={'设为管理员 · ' + p.name}
                on={admin}
                toggle={() => {
                  if (!busy) toggle(id)
                }}
              />
            </div>
            {admin ? (
              <div className="roleInfo">
                {p.talk ? '在本群提高发言意愿' : '已设为仅回应点名'} · 可管理公告与禁言
              </div>
            ) : (
              <div className="muteLine">
                {silenced ? (
                  <>
                    <span className="timeMuted">禁言至 {pretty(until, true)}</span>
                    <button className="btn" disabled={busy} onClick={() => mute(id, 0)}>
                      解除禁言
                    </button>
                  </>
                ) : (
                  <>
                    <Picker
                      label={'禁言时长 · ' + p.name}
                      value={times[id] || '10'}
                      options={durations}
                      onChange={v => setTimes({ ...times, [id]: v })}
                    />
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => mute(id, Number(times[id] || '10'))}
                    >
                      禁言
                    </button>
                  </>
                )}
              </div>
            )}
          </section>
        )
      })}
      {!list.length && <p className="subtle">没有匹配的群成员</p>}
    </Layer>
  )
}
