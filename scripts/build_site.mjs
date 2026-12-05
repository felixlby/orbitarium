import { parseArgs } from 'node:util';
import { buildSite } from '../src/package/site.mjs';

const { values } = parseArgs({options:{
  data:{type:'string'}, out:{type:'string'}, 'leo-catalog':{type:'string'}, overlay:{type:'string',multiple:true},
  'pack-only':{type:'boolean'}, offline:{type:'boolean'}, hosted:{type:'boolean'}, package:{type:'string'}, config:{type:'string'},
  'previous-package':{type:'string'},
}});

await buildSite(values);
