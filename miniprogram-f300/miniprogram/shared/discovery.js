// Generated from shared/discovery.mjs by scripts/sync_shared.mjs
// Reading material only. Never merge these entries into clinical exercises or plans.
const references = [
  ['turn', 'neck', 'flexibility', 'sitting', '坐姿转头', 'Seated neck rotation',
    '坐稳，放松双肩。头缓慢转向一侧，再回到正中，换另一侧。只转到舒适的位置。',
    'Sit upright with relaxed shoulders. Turn your head gently to one side, return to centre and switch sides. Stay within a comfortable range.'],
  ['wall', 'shoulder', 'strength', 'strength', '靠墙俯卧撑', 'Wall press-up',
    '面向墙站立，双手与肩同宽，撑在胸口高度。背部保持平直，屈肘靠近墙面，再慢慢推回。',
    'Face a wall with hands at chest height, shoulder-width apart. Keep your back straight, bend your elbows close to your sides and slowly push back.'],
  ['step', 'lower', 'balance', 'balance', '侧向并步', 'Sideways stepping',
    '在墙或稳固的椅子旁，双膝微屈。一脚向侧方迈出，另一脚跟上并拢。保持上身平稳。',
    'Stay by a wall or sturdy chair. With knees slightly bent, step sideways and bring the other foot alongside. Keep your trunk steady.'],
  ['march', 'hip', 'coordination', 'sitting', '坐姿交替抬膝', 'Seated marching',
    '双脚平放，双手扶住椅面两侧。屈膝抬起一条腿，缓慢放回，再换另一条腿。',
    'Sit with both feet flat and hold the sides of the seat. Lift one bent knee, lower it slowly and alternate sides.'],
  ['twist', 'back', 'flexibility', 'sitting', '坐姿转体', 'Seated upper-body twist',
    '双脚平放，双臂交叉放在胸前。髋部保持不动，轻轻转动上身，再回正换侧。',
    'Keep both feet flat and cross your arms over your chest. Keep the hips still as you gently turn your upper body. Return to centre and change sides.'],
  ['heel', 'ankle', 'strength', 'strength', '扶椅提踵', 'Supported heel raises',
    '双手扶稳椅背，缓慢抬起两侧脚跟，再有控制地落回地面。',
    'Hold a sturdy chair back with both hands. Slowly raise both heels, then lower them with control.'],
  ['walk', 'lower', 'balance', 'balance', '脚跟接脚尖走', 'Heel-to-toe walking',
    '沿墙扶稳，目视前方。把一只脚的脚跟放在另一只脚的脚尖前，左右脚交替向前。',
    'Use a wall for support and look ahead. Place one heel just in front of the opposite toes, alternating feet as you move forward.'],
  ['calf', 'lower', 'flexibility', 'flexibility', '扶墙拉伸小腿', 'Calf stretch',
    '双手扶墙，双脚前后分开。前膝微屈，后腿伸直，两脚保持贴地，感受后侧小腿轻微牵拉。',
    'Place hands on a wall, one foot behind the other. Bend the front knee, keeping the back leg straight and both feet flat for a gentle calf stretch.'],
];

const parts = {
  neck: '颈部', shoulder: '肩部', back: '背部', elbow: '肘部', wrist: '手腕',
  hip: '髋部', knee: '膝盖', ankle: '踝部', lower: '下肢', upper: '上肢',
};
const types = { strength: '力量', balance: '平衡', flexibility: '柔韧', coordination: '协调' };
const levels = { easy: '简单', medium: '中等', hard: '困难' };

function normalize(map, value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return Object.keys(map).find(id => id === key.toLowerCase() || map[id] === key) || key;
}

function browseLibrary(records, filters = {}, english = false) {
  const local = (zh, en) => english ? en : zh;
  const title = (map, id) => {
    if (!Object.prototype.hasOwnProperty.call(map, id)) return id;
    const name = { lower: 'Lower limbs', upper: 'Upper limbs' }[id] || id[0].toUpperCase() + id.slice(1);
    return local(map[id], name);
  };
  const guides = references.map(([key, part, type, source, zh, en, summary, translation]) => ({
    id: 'guide-' + key, name: local(zh, en), part, type, level: '',
    description: local(summary, translation),
    sourceUrl: 'https://www.nhs.uk/live-well/exercise/' + source + '-exercises/',
  }));
  const items = records.map(record => ({
    id: record._id || record.id, name: record.name, description: record.description || '',
    part: normalize(parts, record.body_part), level: normalize(levels, record.difficulty),
    type: normalize(types, record.metadata?.training_type || record.category),
    video: record.video_url || '', image: record.image_url || '',
    timestamp: Date.parse(record.created_at) || 0, record,
  })).concat(guides);
  const options = (map, field) => {
    const keys = new Set(items.map(item => item[field]).filter(Boolean));
    return [{ value: 'all', label: local('全部', 'All') },
      ...[...new Set([...Object.keys(map), ...keys])].filter(key => keys.has(key) && key !== 'all')
        .map(value => ({ value, label: title(map, value) }))];
  };
  const query = (filters.query || '').toLowerCase().trim();
  const matches = items.filter(item => {
    const tags = [title(parts, item.part), title(types, item.type), title(levels, item.level)];
    if (item.video) tags.push(local('视频示范', 'Video'));
    else if (item.image) tags.push(local('图解', 'Illustrated'));
    if (item.sourceUrl) tags.push(local('NHS 图解', 'NHS guide'));
    item.tags = tags.filter(Boolean).join(' · ');
    return ['part', 'type', 'level'].every(k => !filters[k] || filters[k] === 'all' || filters[k] === item[k])
      && (!filters.video || item.video)
      && [item.name, item.description, item.tags, item.part, item.type, local('康复练习库', 'Exercise library')]
        .some(s => typeof s === 'string' && s.toLowerCase().includes(query));
  });
  if (filters.latest) matches.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  return {
    parts: options(parts, 'part'), types: options(types, 'type'), levels: options(levels, 'level'),
    hasVideo: items.some(item => item.video), hasDates: items.some(item => item.timestamp),
    items: matches,
  };
}

async function loadLibrary(fetchPage) {
  const rows = [];
  const seen = new Set();
  const limit = 100;
  for (;;) {
    const page = await fetchPage({ skip: rows.length, limit });
    if (!Array.isArray(page)) throw new Error('Invalid exercise list');
    for (const item of page) {
      const id = item && (item._id || item.id);
      if (typeof id !== 'string' || !id || seen.has(id) || typeof item.name !== 'string') {
        throw new Error('Invalid exercise page');
      }
      seen.add(id);
      rows.push(item);
    }
    if (page.length < limit) return rows;
  }
}


module.exports = {
  browseLibrary,
  loadLibrary,
};
