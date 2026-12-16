import { openProfile } from '../plugin/index.mjs';
const [root,source] = process.argv.slice(2);
const store=await openProfile(root,Buffer.from(process.env.PLATFORM_FIXTURE_KEY,'base64url'));
process.stdout.write(JSON.stringify(store.beginRefresh(source))+'\n');
setInterval(()=>{},1000);
