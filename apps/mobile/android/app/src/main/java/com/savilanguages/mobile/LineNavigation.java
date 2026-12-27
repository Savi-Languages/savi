package com.savilanguages.mobile;
/** Matches shared sidecarSync: previous restarts after an 800ms grace. */
final class LineNavigation {
  static long next(long[] starts,long position) {
    for(long start:starts)if(start>position)return start;
    return -1;
  }
  static long previous(long[] starts,long position) {
    int i=-1;
    for(int n=0;n<starts.length&&starts[n]<position;n++)i=n;
    if(i<0)return -1;
    return position-starts[i]<=800&&i>0?starts[i-1]:starts[i];
  }
}
