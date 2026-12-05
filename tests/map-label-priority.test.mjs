import test from 'node:test';
import assert from 'node:assert/strict';
import {labelPriority, satellitePurpose} from '../web/map/label-priority.js';

test('mission priorities are independent of country, aliases and catalog numbering',()=>{
  // USA, Russia, Japan, China, India, Europe. Cosmos 2417 exposes no mission in its name.
  for (const norad of [24876,28915,37158,37384,39199,41549]) {
    assert.equal(labelPriority({norad,name:'unlabelled payload'}),2);
  }
  for (const norad of [25544,48274,16609,6633]) assert.equal(labelPriority({norad}),0);
  for (const norad of [20580,50463,40930,39253]) assert.equal(labelPriority({norad}),1);
  for (const name of ['ONEWEB-0999','QIANFAN-999','STARLINK-98765','GSAT-TEST']) {
    assert.equal(labelPriority({name}),3);
  }
  for (const name of ['INSAT-3DS','FENGYUN 4D','HIMAWARI 12','METOP-SG','GOES-30']) {
    assert.equal(labelPriority({name}),4);
  }
  assert.equal(labelPriority({norad:26871}),4);
  assert.equal(labelPriority({name:'ISS DEB'}),5);
  assert.equal(labelPriority({name:'STARLINK-EXAMPLE',category:'rocketBody'}),5);
  assert.equal(labelPriority({name:'A newly cataloged object'}),5);
});

test('the target directory groups catalog missions by purpose and distinguishes unidentified objects from hardware',()=>{
  for (const [norad,purpose] of [[25544,'station'],[43435,'astronomy'],[28915,'navigation'],[59276,'communications'],
    [26871,'weather'],[49260,'earthObservation'],[30581,'science'],[59228,'deepSpace'],[44063,'spaceflight'],[2,'technology']]) {
    assert.equal(satellitePurpose({norad:String(norad),name:'Imported payload'}),purpose);
  }
  assert.equal(satellitePurpose({name:'STARLINK-NEW',category:'inactivePayload'}),'communications');
  assert.equal(satellitePurpose({name:'KEPLER-100 (COMM)'}),'communications');
  assert.equal(satellitePurpose({norad:25544,name:'Generic hardware',obj_type:'ROCKET_BODY'}),'nonPayload');
  assert.equal(satellitePurpose({name:'STARLINK-NEW',alternate:{sat:{category:'debris'}}}),'nonPayload');
  assert.equal(satellitePurpose({name:'Unidentified target',obj_type:'OTHER'}),'unknown');
});
