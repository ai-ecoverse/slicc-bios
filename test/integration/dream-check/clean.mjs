import { exit } from 'node:process';
import { alarm, removed, tell, workDir } from './report.mjs';

if (await removed(workDir())) console.log('The browser’s profile is gone.');
else {
  tell(alarm(['The browser’s profile couldn’t be deleted.']));
  console.log('::error::The browser’s profile couldn’t be deleted.');
  exit(1);
}
