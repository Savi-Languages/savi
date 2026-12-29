package com.savilanguages.mobile;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import org.junit.Test;
import static org.junit.Assert.*;

public class InboxSessionTest {
  private final InboxSession session = new InboxSession();
  private final List<InboxSession.Owner> jobs = new ArrayList<>();

  @Test public void coldStartWaitsForSameOwnerAndQueuesEachShareOnce()
      throws Exception {
    assertTrue(session.receive("a", jobs::add));
    assertTrue(session.receive("a", jobs::add));
    assertTrue(jobs.isEmpty());
    assertThrows(IOException.class, () -> session.checked("a"));
    assertTrue(session.select("a"));
    assertTrue(session.select("a"));
    assertEquals(2, jobs.size());
    assertSame(session.checked("a"), jobs.get(0));
    assertTrue(session.receive("a", jobs::add));
    assertEquals(3, jobs.size());
    assertThrows(IOException.class, () -> session.checked("b"));
  }

  @Test public void coldAccountMismatchNeverReplaysTheOldIntent() {
    assertTrue(session.receive("a", jobs::add));
    assertFalse(session.select("b"));
    assertFalse(session.receive("a", jobs::add));
    assertTrue(session.select("a"));
    assertTrue(jobs.isEmpty());
  }

  @Test public void signedOutLaunchDropsQueuedWorkUntilSharedAgain() {
    assertFalse(session.receive("", jobs::add));
    assertTrue(session.receive("a", jobs::add));
    assertFalse(session.select(""));
    assertFalse(session.receive("a", jobs::add));
    assertTrue(session.select("a"));
    assertTrue(jobs.isEmpty());
    assertTrue(session.receive("a", jobs::add));
    assertEquals(1, jobs.size());
  }
}
