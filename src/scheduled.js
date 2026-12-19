import { appService } from './lib/forge.js';

// Daily scheduled scan (scheduledTrigger, interval: day). Re-checks
// every sealed approval as the app and comments once per void state and once per expired receipt,
// catching edits the issue-updated trigger ever missed. Verdicts are
// already computed live on read; this scan is about notification
// completeness. The function form of scheduledTrigger needs no
// additional scope beyond the app's existing four.
export async function dailyScan() {
  try {
    const result = await appService().scanAll();
    console.log(
      `StillTrue daily scan: ${result.scanned} sealed approvals checked, ${result.notified} notifications posted.`,
    );
    return result;
  } catch (error) {
    console.error(`StillTrue daily scan failed: ${error.message}`);
    return { scanned: 0, notified: 0, error: error.message };
  }
}
