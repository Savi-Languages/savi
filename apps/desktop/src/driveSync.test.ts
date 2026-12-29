// driveSyncCycle tests over a fake Drive + scripted daemon fetch.
//
// Trick: the fake Drive echoes md5 = the uploaded byte content (decoded), and
// the daemon returns bytes `content-<kind>` with manifest md5 `content-<kind>`.
// So a correct upload verifies automatically; a mismatch is forced by flipping
// the fake to return "corrupt".
import "./driveSync.cycle.cases";
import "./driveSync.upload.cases";
import "./driveSync.merge.cases";
import "./driveSync.review.cases";
