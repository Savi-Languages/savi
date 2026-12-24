package com.savilanguages.mobile;
import org.junit.Test;
import static org.junit.Assert.*;
public class LineNavigationTest {
 @Test public void matchesDesktopPreviousGraceAndGaps(){
  long[] starts={1000,3000,7000};
  assertEquals(3000,LineNavigation.next(starts,1000));assertEquals(-1,LineNavigation.next(starts,7000));
  assertEquals(1000,LineNavigation.previous(starts,3300));assertEquals(3000,LineNavigation.previous(starts,4500));
  assertEquals(3000,LineNavigation.previous(starts,6000));assertEquals(-1,LineNavigation.previous(starts,500));
 }
}
