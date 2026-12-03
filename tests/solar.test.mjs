import test from 'node:test';
import assert from 'node:assert/strict';
import {au, sunRadius, sunlightFraction} from '../web/solar.js';

test('daylight, umbra, antumbra, and Earth beyond the Sun', () => {
  for (const radius of [1.06, 6.61, 60]) {
    assert.equal(sunlightFraction(radius,0,0,au,0,0),1);
    assert.equal(sunlightFraction(-radius,0,0,au,0,0),0);
  }
  const fraction = sunlightFraction(-430,0,0,au,0,0);
  assert.ok(fraction > .74 && fraction < .75);
  assert.equal(sunlightFraction(2*au,0,0,au,0,0),1);
});

test('penumbra agrees with independent rays sampled across the solar disk', () => {
  for (const radius of [1.07,6.61,60]) {
    const horizon = Math.asin(1/radius), angular = Math.asin(sunRadius/au);
    let previous = -1;
    for (const offset of [-1,-.8,-.4,0,.4,.8,1]) {
      const angle = horizon + offset*angular;
      const c = Math.cos(angle), s = Math.sin(angle);
      const lit = sunlightFraction(-radius,0,0,-radius+au*c,au*s,0);
      let clear = 0, total = 0;
      for (let j=-99.5;j<100;j++) for (let i=-99.5;i<100;i++) {
        if (i*i+j*j>10000) continue;
        const u=i/100*Math.tan(angular), v=j/100*Math.tan(angular);
        const axial=(c-u*s)/Math.sqrt(1+u*u+v*v);
        if (axial<=0 || radius*radius*(1-axial*axial)>=1) clear++;
        total++;
      }
      assert.ok(Math.abs(lit-clear/total)<.006,`radius ${radius}, offset ${offset}: ${lit} vs ${clear/total}`);
      assert.ok(lit>previous);
      previous = lit;
    }
  }
});
