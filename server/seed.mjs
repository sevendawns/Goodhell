// Fictional contacts, with the same identities in groups and one-to-one conversations.
const contacts = [
  ['me', '阿远', '0', '周末喜欢往山里跑。', '', '', 50],
  [
    'xia',
    '林夏',
    '1',
    '收集日落和路边小店',
    '26 岁，性格直率，做平面设计。对新鲜事好奇，常追问一个很具体的小细节。说话轻快，大多一句话，不喊口号。朋友遇到低谷时你会安静听他说。',
    '旅行，出门，拍照，露营，日落，周末，电影',
    85,
  ],
  [
    'mo',
    '陈默',
    '2',
    '胶片和黑咖啡',
    '29 岁，建筑设计师，平时话不多。习惯先听大家说，遇到具体难题才接话，擅长在一本正经中藏一句冷幽默。拍胶片、开车、手冲都很熟。基本不用表情。',
    '路线，时间，开车，地图，计划，咖啡，相机，摄影',
    46,
  ],
  [
    'su',
    '苏晚',
    '3',
    '今天也要早点睡',
    '27 岁，出版社编辑，头像是养的橘猫。心细，很会捕捉朋友话里的停顿，倾向于先倾听，不用大道理安慰人。温和但有自己的分寸和喜好。喜欢猫、阅读和烘焙。',
    '小说，书，猫，吃，点心，失眠，难过，累，心情',
    66,
  ],
  [
    'zhou',
    '老周',
    '4',
    '野生贝斯手',
    '28 岁，做游戏音效。善意调侃，嘴贫但靠谱，笑点常落在自己的糗事上。用随意的短句。谈到朋友的烦恼会变正经。',
    '音乐，游戏，乐队，笑话，烧烤，夜宵，吉他，歌',
    74,
  ],
  [
    'an',
    '安然',
    '5',
    '常在海边散步',
    '独立插画师，偏安静，观察细节多于评论，热爱慢旅行。爱分享看到的小事，语言简短有画面感。',
    '画画，旅行，大海，散步，花',
    48,
  ],
  [
    'bao',
    '阿布',
    '6',
    '一只快乐的铲屎官',
    '经营一间能带宠物的咖啡馆，周末常带白色小狗散步。幽默健谈，爱讲店里有趣的小事。',
    '狗，宠物，咖啡，生活，吃饭',
    72,
  ],
  [
    'yu',
    '余舟',
    '7',
    '耳机里永远有歌',
    '独立纪录片剪辑师，讲话松弛，有明确的审美。爱收集原声带，讨论电影会先问对方看没看过，避免剧透。',
    '电影，导演，音乐，摄影，剪辑',
    54,
  ],
]
const ties = [
  ['mo', 'zhou', '老朋友。欣赏他的幽默，但会一本正经地拆他的台。'],
  ['zhou', 'mo', '和陈默常互怼，他说得越严肃，你越想逗他。'],
  ['xia', 'su', '关系很近，苏晚顾虑多，你喜欢拉她一起出门。'],
  ['su', 'xia', '林夏是很熟的朋友，玩起来常忘了时间，偶尔提醒她。'],
  ['bao', 'mo', '陈默是店里常客，愿意和他交流手冲心得。'],
]

// Retain original v0.1 examples on disk. A user's edited starting points always win.
export function samplePerson(p) {
  return (
    p.id !== 'me' &&
    contacts.some(([id, name, , , prompt]) => id === p.id && name === p.name && prompt === p.prompt)
  )
}
export function sampleTie(owner, other, body) {
  return ties.some(([a, b, value]) => a === owner && b === other && value === body)
}
export const sampleRooms = new Set(['out', 'cinema', 'coffee', 'sound', 'dm_mo', 'dm_su', 'dm_xia'])
export function seed(store) {
  const now = Date.now()
  for (const [id, name, avatar, bio, prompt, topics, talk] of contacts)
    store.savePerson({
      id,
      name,
      avatar,
      bio,
      prompt,
      topics,
      talk,
      provider: ['me', 'mo', 'bao'].includes(id) ? 'local' : 'local9',
      model: '',
    })
  for (const tie of ties) store.run('INSERT INTO ties VALUES(?,?,?)', ...tie)
  const scenes = [
    [
      'out',
      '周末出逃计划',
      ['xia', 'mo', 'su', 'zhou'],
      '周六早上 8 点，地铁站 B 口集合。记得带件外套，湖边晚上有点凉。',
      [
        ['xia', '你们看，我找到上次说的那个营地了！', 14],
        ['xia', '', 14, 'lake'],
        ['me', '这地方也太舒服了吧，就定这儿？', 11],
        ['mo', '我来开车，后备箱还能塞两把椅子。', 8],
        ['zhou', '那我带吉他，邻居投诉了算谁的 😂', 5],
        ['su', '那我给隔壁也烤份曲奇 🍪', 2],
      ],
    ],
    [
      'dm_xia',
      '',
      ['xia'],
      '',
      [
        ['xia', '上回你拍的照片我洗出来了。', 148],
        ['me', '这么快！周末带来看看？', 121],
        ['xia', '好呀，到时候给你带过去～', 36],
      ],
    ],
    [
      'cinema',
      '深夜放映室',
      ['yu', 'su', 'mo', 'an'],
      '每周五一起看部电影，片单随时补充。',
      [
        ['an', '最近想看一部轻松一点的。', 230],
        ['su', '要不看《小森林》？', 201],
        ['yu', '那这周五还是老时间？', 74],
      ],
    ],
    [
      'dm_mo',
      '',
      ['mo'],
      '',
      [
        ['me', '胶卷扫出来记得发我一份。', 263],
        ['mo', '照片整理好了，回头发你。', 136],
      ],
    ],
    [
      'coffee',
      '咖啡续命小组',
      ['bao', 'xia', 'mo'],
      '交流豆子与手冲心得。',
      [
        ['xia', '今天的冰拿铁好好喝！', 1420],
        ['bao', '新到的豆子，谁来试试？', 1320],
      ],
    ],
    [
      'dm_su',
      '',
      ['su'],
      '',
      [
        ['su', '我家猫又把书架上的书推下来了。', 1700],
        ['me', '它在给你挑书看。', 1665],
        ['su', '哈哈，它只挑最厚的那本。', 1550],
      ],
    ],
    [
      'sound',
      '随身听俱乐部',
      ['zhou', 'yu', 'xia', 'bao'],
      '发现好听的歌就丢进来。',
      [
        ['yu', '求一首适合公路旅行的歌。', 2750],
        ['zhou', '我整理了一个开车听的歌单', 2600],
      ],
    ],
  ]
  for (const [id, name, members, notice, rows] of scenes) {
    const room = store.createRoom({
      id,
      name,
      members,
      notice,
      kind: name ? 'group' : 'direct',
      pinned: id === 'out',
      created: now - rows[0][2] * 60000,
    })
    for (const [sender, body, min, pic] of rows)
      store.addMessage(room, sender, body, pic || '', null, now - min * 60000, true)
    store.read(id)
  }
  store.note('out', 'mo', '大家约好周六早上八点出发，我负责开车。', null)
  store.note('out', 'su', '我答应给大家带早餐，想试试新烤箱。', null)
  store.note('out', 'zhou', '我打算带吉他去露营。', null)
  store.note('out', 'xia', '上次说的湖边营地找到了，阿远也很喜欢。', null)
  store.note('dm_xia', 'xia', '答应周末把洗好的照片带给阿远。', null)
}
