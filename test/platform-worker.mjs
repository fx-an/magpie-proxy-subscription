import { openProfile } from '../plugin/index.mjs';
const [root,source,mode] = process.argv.slice(2);
const store=await openProfile(root,Buffer.from(process.env.PLATFORM_FIXTURE_KEY,'base64url'));
if (mode==='inspect') {
  process.stdout.write(JSON.stringify({status:store.view().sources.find(s=>s.id===source).status,recovered:store.recoverRefreshes()})+'\n');
  store.close();
} else {
  process.stdout.write(JSON.stringify(store.beginRefresh(source))+'\n');
  // Retain the store in a live callback so its SQLite lease cannot be finalized
  // while the fixture deliberately waits for its parent to end this process.
  setInterval(()=>{if(!store.view().sources.length)process.exit(2);},1000);
}
