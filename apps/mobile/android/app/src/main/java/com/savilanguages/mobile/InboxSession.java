package com.savilanguages.mobile;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/** One Capacitor bridge lifetime. A remembered ID alone never authorizes a copy. */
final class InboxSession {
  static final class Owner {
    final String id;
    private volatile boolean active;

    Owner(String id) {
      this.id = id == null ? "" : id;
      active = !this.id.trim().isEmpty();
    }

    boolean isActive() {
      return active;
    }

    void check() throws IOException {
      if (!active) throw new IOException();
    }

    private synchronized void revoke() {
      active = false;
    }
  }

  private final List<Consumer<Owner>> waiting = new ArrayList<>();
  private String expected;
  private Owner selected;

  synchronized boolean receive(String remembered, Consumer<Owner> enqueue) {
    if (remembered == null || remembered.trim().isEmpty()) return false;
    if (selected != null) {
      if (!selected.id.equals(remembered)) return false;
      enqueue.accept(selected);
    } else {
      // The launch intent arrives before the web app has restored its session.
      if (waiting.size() >= InboxStage.MAX_ITEMS ||
          (expected != null && !expected.equals(remembered)))
        return false;
      expected = remembered;
      waiting.add(enqueue);
    }
    return true;
  }

  synchronized boolean select(String id) {
    if (selected != null && selected.id.equals(id)) return true;
    if (selected != null) selected.revoke();
    selected = new Owner(id);
    boolean matched = waiting.isEmpty() || selected.id.equals(expected);
    if (matched) {
      for (Consumer<Owner> enqueue : waiting) enqueue.accept(selected);
    }
    waiting.clear();
    expected = null;
    return matched;
  }

  synchronized Owner checked(String id) throws IOException {
    if (selected == null || !selected.id.equals(id)) throw new IOException();
    selected.check();
    return selected;
  }
}
