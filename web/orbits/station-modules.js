// Permanent assembly events (UTC). Visiting vehicles and released objects keep their own orbits.
// The catalog IDs remain independent even when their elements describe one assembly.
const stations = [
  ['ISS', [[25544], [25575,'1998-12-07T02:48Z'], [26400,'2000-07-26T01:45Z'],
    [26700,'2001-02-10T18:57Z'], [49044,'2021-07-29T13:29Z']]],
  ['Tiangong', [[48274], [53239,'2022-07-24T19:13Z'], [54216,'2022-10-31T20:27Z']]]
];

export function linkStationModules(targets) {
  const groups = [];
  const entries = new Map(stations.flatMap(([,modules]) => modules.map(([id]) => [id,null])));
  targets.forEach((target,index) => {
    const id = Number(target.norad);
    if (target.sat && !target.track && entries.has(id)) entries.set(id,{target,index});
  });
  for (const [name,modules] of stations) {
    const group = {name,members:[],solutions:[]};
    for (const [id,docking] of modules) {
      const member = entries.get(id);
      if (!member) continue;
      member.joined = docking ? Date.parse(docking) : -Infinity;
      member.epoch = (member.target.sat.satrec.jdsatepoch-2440587.5)*86400000;
      member.target.stationMember = member;
      member.group = group;
      group.members.push(member);
    }
    if (!group.members.length) continue;
    // On equal epochs the primary station ID wins, regardless of feed or catalog order.
    group.solutions = group.members.filter(m => m.epoch >= m.joined).sort((a,b) => b.epoch-a.epoch);
    groups.push(group);
  }
  return groups;
}

export function stationSolution(member,time) {
  if (!member || time < member.joined) return null;
  return member.group.solutions.find(candidate => time >= candidate.joined) || null;
}

// A docked assembly can appear under several catalog IDs in a multi-target search.
// Merge only identical windows propagated from the same solution throughout.
export function distinctStationWindows(rows,selected) {
  const results=[],windows=new Map();
  for (const row of rows) {
    const member=row.target.stationMember, solution=stationSolution(member,row.start);
    if (!solution || stationSolution(member,row.stop)!==solution) {
      results.push(row);
      continue;
    }
    const key=[solution.target.id,row.start,row.peak,row.stop].join('|');
    const index=windows.get(key);
    if (index===undefined) {
      windows.set(key,results.length);
      results.push(row);
    } else if (row.target.id===selected ||
        (results[index].target.id!==selected && member===member.group.members[0])) {
      results[index]=row;
    }
  }
  return results;
}

// Prefer the selected catalog entry for picking and labeling a shared position.
export function stationMarkerDuplicates(groups,time,selected,valid,duplicates) {
  duplicates.clear();
  for (const group of groups) {
    let visible;
    for (const member of group.members) {
      if (!valid[member.index] || member.target.hidden || !stationSolution(member,time)) continue;
      if (!visible) visible = member;
      else if (member.target.id === selected) {
        duplicates.add(visible.index);
        visible = member;
      } else duplicates.add(member.index);
    }
  }
}
