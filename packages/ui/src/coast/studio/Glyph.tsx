import { cloneElement } from "react";
const drawings = {
  Wifi: (
    <svg
      className="ic ic-wifi"
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 20h.01"></path>
      <path d="M2 8.82a15 15 0 0 1 20 0"></path>
      <path d="M5 12.859a10 10 0 0 1 14 0"></path>
      <path d="M8.5 16.429a5 5 0 0 1 7 0"></path>
    </svg>
  ),
  Signal: (
    <svg width="18" height="14" viewBox="0 0 18 14" fill="currentColor">
      <path d="M0 8h3v5H0zm4-3h3v8H4zm4-2h3v10H8zm4-2h3v12h-3z"></path>
    </svg>
  ),
  Logo: (
    <svg
      aria-hidden="true"
      className="mark"
      width="30"
      height="30"
      viewBox="0 0 32 32"
      strokeWidth="4.5"
      stroke="currentColor"
      strokeLinecap="round"
      fill="none"
    >
      <path d="M4 16v6"></path>
      <path d="M10 10v17"></path>
      <path d="M16 5v21"></path>
      <path d="M22 8v13"></path>
      <path d="M28 11v4"></path>
    </svg>
  ),
  Find: (
    <svg
      className="ic ic-search"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m21 21-4.34-4.34"></path>
      <circle cx="11" cy="11" r="8"></circle>
    </svg>
  ),
  Add: (
    <svg
      className="ic ic-plus"
      aria-hidden="true"
      width="23"
      height="23"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14"></path>
      <path d="M12 5v14"></path>
    </svg>
  ),
  Languages: (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m5 8 6 6m-7 0 6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10M14 18h6" />
    </svg>
  ),
  Language: (
    <svg
      className="ic ic-globe"
      aria-hidden="true"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10"></circle>
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"></path>
      <path d="M2 12h20"></path>
    </svg>
  ),
  Harbor: (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="400"
      height="186"
      viewBox="0 0 400 186"
      fill="none"
      preserveAspectRatio="xMidYMid slice"
    >
      <path d="M0 0H400V186H0Z" fill="var(--coast-art-c2e4ff)"></path>
      <circle cx="123" cy="70" r="40" fill="var(--coast-art-ffcd3d)"></circle>
      <path
        d={
          "M0 56Q10 42 22 47Q42 21 63 41Q82 35 93 53H123L65 57H" +
          "0M174 29L203 24Q215 7 235 18Q258 -6 277 22L312 25Z M" +
          "0 70L69 67L38 72Z"
        }
        fill="var(--coast-art-e9f6ff)"
      ></path>
      <path
        d="M0 80L24 72L55 79L72 78L111 94L146 89L175 97L219 93L238 111H0Z"
        fill="var(--coast-art-80beff)"
      ></path>
      <path
        d="M0 84L34 89L48 96L91 104L100 114H0Z"
        fill="var(--coast-art-337efd)"
      ></path>
      <path d="M0 104H400V186H0Z" fill="var(--coast-art-337efd)"></path>
      <path
        d={
          "M0 104H205L134 109H79L216 111L153 115L192 116L128 12" +
          "3L44 120L86 117L20 115L75 111L0 109Z"
        }
        fill="var(--coast-art-80beff)"
      ></path>
      <path d="M0 161l29 -1 -21 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M66 119l22 -1 -16 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M251 158l30 -1 -22 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M147 165l38 -1 -28 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M89 136l30 -1 -22 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M113 107l5 -1 -3 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M60 174l36 -1 -27 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M84 165l24 -1 -18 3Z" fill="var(--coast-art-80beff)"></path>
      <path d="M150 138l29 -1 -21 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M103 151l29 -1 -21 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M233 114l44 -1 -33 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M88 161l14 -1 -10 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M354 126l8 -1 -6 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M49 107l19 -1 -14 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M316 166l21 -1 -15 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M53 162l19 -1 -14 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M124 121l30 -1 -22 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M131 165l29 -1 -21 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M51 153l4 -1 -3 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M386 149l43 -1 -32 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M85 136l42 -1 -31 1Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M109 114l29 -1 -21 3Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M379 130l45 -1 -33 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M351 119l10 -1 -7 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M6 177l38 -1 -28 1Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M156 173l34 -1 -25 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M327 118l47 -1 -35 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M100 138l37 -1 -27 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M110 139l44 -1 -33 3Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M57 172l25 -1 -18 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M249 106l11 -1 -8 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M144 121l43 -1 -32 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M88 121l15 -1 -11 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M260 164l35 -1 -26 3Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M189 146l48 -1 -36 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M37 162l21 -1 -15 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M57 172l14 -1 -10 3Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M334 177l35 -1 -26 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M166 120l17 -1 -12 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M180 122l37 -1 -27 3Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M249 129l44 -1 -33 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M174 182l39 -1 -29 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M125 178l36 -1 -27 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M273 127l33 -1 -24 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M353 175l48 -1 -36 1Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M322 111l16 -1 -12 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M91 182l34 -1 -25 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M294 176l5 -1 -3 3Z" fill="var(--coast-art-80beff)"></path>
      <path d="M241 160l29 -1 -21 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M202 127l23 -1 -17 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M53 169l20 -1 -15 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M161 164l23 -1 -17 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M107 115l23 -1 -17 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M172 122l19 -1 -14 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M326 108l42 -1 -31 3Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M73 166l33 -1 -24 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M149 179l6 -1 -4 3Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M69 164l11 -1 -8 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M289 113l49 -1 -36 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M386 164l8 -1 -6 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M373 139l43 -1 -32 1Z" fill="var(--coast-art-1052d3)"></path>
      <path
        d="M137 126L135 95L113 126Z M141 125L140 103L151 125Z"
        fill="var(--coast-art-ffffff)"
      ></path>
      <path d="M112 128H153L145 133H121Z" fill="var(--coast-art-072f87)"></path>
      <path
        d="M138 94V128"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path d="M112 135H148L127 138H99Z" fill="var(--coast-art-1052d3)"></path>
      <path
        d={
          "M169 129L183 116L211 112L222 99L252 86L281 82L289 77" +
          "L316 78L346 64L384 69L400 63V186H301L293 167L252 160" +
          "L251 141L225 138L208 131Z"
        }
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d={
          "M170 126L190 113L224 104L242 91L269 85L296 75L317 76" +
          "L348 61L400 53V98L340 111L328 123L312 113L284 139L27" +
          "8 128L274 146L252 136L262 105L234 134L241 112L216 12" +
          "3L222 112L190 126Z"
        }
        fill="var(--coast-art-1052d3)"
      ></path>
      <path
        d={
          "M180 119L223 101L254 85L313 75L354 59L400 53V64L343 " +
          "71L302 88L253 91L233 104L209 109Z"
        }
        fill="var(--coast-art-337efd)"
      ></path>
      <path
        d={
          "M230 92V79L245 68L263 77V85Z M268 83L274 37H288L295 " +
          "79Z M274 32H288V24H274Z"
        }
        fill="var(--coast-art-ffffff)"
      ></path>
      <path
        d="M280 37H288L294 79L282 80Z M246 71L263 77V86L246 90Z"
        fill="var(--coast-art-80beff)"
      ></path>
      <path
        d={
          "M225 80L241 67L262 65L271 77L246 78L240 72L232 80Z M" +
          "273 45H289L290 54H272Z M270 24L281 15L292 24Z"
        }
        fill="var(--coast-art-ff6036)"
      ></path>
      <path
        d={
          "M273 32V24H276V32H285V24H289V32H293V36H269V32Z M275 " +
          "80V70H280V80Z M235 91V83H239V90Z M252 81H257V85H252Z"
        }
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M281 16V11M278 61V63M279 41V42"
        stroke="var(--coast-art-072f87)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M307 82q-6 -3 -1 -27q8 27 1 27"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M315 79q-6 -3 -1 -30q8 30 1 30"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M323 76q-6 -3 -1 -34q8 34 1 34"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M360 67q-6 -3 -1 -31q8 31 1 31"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M368 66q-6 -3 -1 -18q8 18 1 18"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M379 66q-6 -3 -1 -23q8 23 1 23"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M210 108q-6 -3 -1 -15q8 15 1 15"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M218 107q-6 -3 -1 -15q8 15 1 15"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M202 111q-6 -3 -1 -23q8 23 1 23"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d={
          "M0 140L21 147L33 160L62 157L78 169L116 186H0Z M224 1" +
          "86L261 167L287 170L303 159L324 153L347 129L400 115V1" +
          "86Z"
        }
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d={
          "M22 163L71 167L47 170L80 178L91 186H0V171Z M320 153L" +
          "356 124L400 108V125L380 128L345 155L377 121Z"
        }
        fill="var(--coast-art-1052d3)"
      ></path>
      <path
        d="M164 52q12 0 12 5q3 -6 12 -7"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M189 41q8 0 8 5q3 -6 8 -7"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M199 57q6 0 6 5q3 -6 6 -7"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M69 21q7 0 7 5q3 -6 7 -7"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
    </svg>
  ),
  Read: (
    <svg
      className="ic ic-book-open"
      aria-hidden="true"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 5v16"></path>
      <path
        d={
          "M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3." +
          "002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a" +
          "2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z"
        }
      ></path>
    </svg>
  ),
  ArrowRight: (
    <svg
      className="ic ic-chevron-right"
      aria-hidden="true"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m9 18 6-6-6-6"></path>
    </svg>
  ),
  Deck: (
    <svg
      className="ic ic-layers"
      aria-hidden="true"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1." +
          "83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1" +
          ".83z"
        }
      ></path>
      <path
        d={
          "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.5" +
          "8-3.9A1 1 0 0 0 22 12"
        }
      ></path>
      <path
        d={
          "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.5" +
          "8-3.9A1 1 0 0 0 22 17"
        }
      ></path>
    </svg>
  ),
  Next: (
    <svg
      className="ic ic-arrow-right"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14"></path>
      <path d="m12 5 7 7-7 7"></path>
    </svg>
  ),
  Chevron: (
    <svg
      className="ic ic-chevron-right"
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m9 18 6-6-6-6"></path>
    </svg>
  ),
  Train: (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="100"
      height="100"
      viewBox="0 0 100 100"
      fill="none"
      preserveAspectRatio="xMidYMid slice"
    >
      <path d="M0 0H100V100H0Z" fill="var(--coast-art-a3e7df)"></path>
      <circle cx="72" cy="30" r="18" fill="var(--coast-art-ffef84)"></circle>
      <path
        d="M0 59L19 21L39 42L51 25L100 77V100H0Z"
        fill="var(--coast-art-278374)"
      ></path>
      <path
        d="M0 49L14 31L27 53L46 37L68 62L100 40V100H0Z"
        fill="var(--coast-art-064e4d)"
      ></path>
      <path d="M0 64L100 49V76L0 95Z" fill="var(--coast-art-f44628)"></path>
      <path d="M0 68L100 53V64L0 82Z" fill="var(--coast-art-fff)"></path>
      <path
        d="M12 65V82M31 62V80M50 60V77M69 57V74M88 55V70"
        stroke="var(--coast-art-f44628)"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M16 92L93 78"
        stroke="var(--coast-art-5abe9f)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
    </svg>
  ),
  Market: (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="100"
      height="100"
      viewBox="0 0 100 100"
      fill="none"
      preserveAspectRatio="xMidYMid slice"
    >
      <path d="M0 0H100V100H0Z" fill="var(--coast-art-ffd73a)"></path>
      <circle cx="16" cy="69" r="33" fill="var(--coast-art-fc531a)"></circle>
      <circle cx="61" cy="41" r="31" fill="var(--coast-art-ef3616)"></circle>
      <circle cx="85" cy="93" r="32" fill="var(--coast-art-ff7715)"></circle>
      <path
        d={
          "M0 0Q54 -2 56 34Q17 39 0 0M72 84Q35 89 27 55Q64 53 7" +
          "2 84M59 27Q70 3 100 0Q94 39 59 27"
        }
        fill="var(--coast-art-00634a)"
      ></path>
      <path
        d="M53 30L11 8M68 82L34 61M62 25L96 4"
        stroke="var(--coast-art-c0e068)"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
    </svg>
  ),
  Home: (
    <svg
      className="ic ic-house"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"></path>
      <path
        d={
          "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6" +
          "A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
        }
      ></path>
    </svg>
  ),
  Library: (
    <svg
      className="ic ic-library"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m16 6 4 14"></path>
      <path d="M12 6v14"></path>
      <path d="M8 8v12"></path>
      <path d="M4 4v16"></path>
    </svg>
  ),
  Review: (
    <svg
      className="ic ic-layers"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1." +
          "83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1" +
          ".83z"
        }
      ></path>
      <path
        d={
          "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.5" +
          "8-3.9A1 1 0 0 0 22 12"
        }
      ></path>
      <path
        d={
          "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.5" +
          "8-3.9A1 1 0 0 0 22 17"
        }
      ></path>
    </svg>
  ),
  Stats: (
    <svg
      className="ic ic-chart-column"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 3v16a2 2 0 0 0 2 2h16"></path>
      <path d="M18 17V9"></path>
      <path d="M13 17V5"></path>
      <path d="M8 17v-3"></path>
    </svg>
  ),
  More: (
    <svg
      className="ic ic-menu"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 5h16"></path>
      <path d="M4 12h16"></path>
      <path d="M4 19h16"></path>
    </svg>
  ),
  Discover: (
    <svg
      className="ic ic-compass"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10"></circle>
      <path
        d={
          "m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 1" +
          "6.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"
        }
      ></path>
    </svg>
  ),
  Download: (
    <svg
      className="ic ic-download"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 15V3"></path>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
      <path d="m7 10 5 5 5-5"></path>
    </svg>
  ),
  Import: (
    <svg
      className="ic ic-plus"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14"></path>
      <path d="M12 5v14"></path>
    </svg>
  ),
  Search: (
    <svg
      className="ic ic-search"
      aria-hidden="true"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m21 21-4.34-4.34"></path>
      <circle cx="11" cy="11" r="8"></circle>
    </svg>
  ),
  Clear: (
    <svg
      className="ic ic-x"
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 6 6 18"></path>
      <path d="m6 6 12 12"></path>
    </svg>
  ),
  Settings: (
    <svg
      className="ic ic-sliders-horizontal"
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M10 5H3"></path>
      <path d="M12 19H3"></path>
      <path d="M14 3v4"></path>
      <path d="M16 17v4"></path>
      <path d="M21 12h-9"></path>
      <path d="M21 19h-5"></path>
      <path d="M21 5h-7"></path>
      <path d="M8 10v4"></path>
      <path d="M8 12H3"></path>
    </svg>
  ),
  Step: (
    <svg
      className="ic ic-chevron-right"
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m9 18 6-6-6-6"></path>
    </svg>
  ),
  Fruit: (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="400"
      height="260"
      viewBox="0 0 400 260"
      fill="none"
      preserveAspectRatio="xMidYMid slice"
    >
      <path fill="var(--coast-art-a5eee5)" d="M0 0h400v260H0z"></path>
      <path
        fill="var(--coast-art-fff)"
        d={
          "M0 0h400v38q-20 31-40 0-20 31-40 0-20 31-40 0-20 31-" +
          "40 0-20 31-40 0-20 31-40 0-20 31-40 0-20 31-40 0-20 " +
          "31-40 0-20 31-40 0Z"
        }
      ></path>
      <path
        fill="var(--coast-art-008782)"
        d={
          "M0 0h40v38Q20 68 0 38ZM80 0h40v38q-20 30-40 0ZM160 0" +
          "h40v38q-20 30-40 0ZM240 0h40v38q-20 30-40 0ZM320 0h4" +
          "0v38q-20 30-40 0Z"
        }
      ></path>
      <path
        fill="var(--coast-art-00b397)"
        d={
          "M0 74Q59 50 111 114 72 51 46 51q66-17 97 55l171 8q-1" +
          "-47 40-53l-18 34q29-37 64-27v154H0Z"
        }
      ></path>
      <path
        fill="var(--coast-art-07575b)"
        d={
          "M0 106Q33 75 90 159q-5-35-17-48 57 22 53 64l164-2q11" +
          "-38 37-57l-4 23q43-48 77-41v162H0Z"
        }
      ></path>
      <path
        fill="var(--coast-art-ffc640)"
        d="M45 187l223-20 132 21v64l-320 18z"
      ></path>
      <ellipse
        fill="var(--coast-art-0c6b61)"
        cx="198"
        cy="187"
        rx="104"
        ry="20"
      ></ellipse>
      <ellipse
        fill="var(--coast-art-ff9f00)"
        cx="218"
        cy="126"
        rx="58"
        ry="51"
      ></ellipse>
      <path
        fill="var(--coast-art-ff620d)"
        d="M243 81a57 49 3 1 1-84 50q58 46 84-50Z"
      ></path>
      <path
        fill="var(--coast-art-076255)"
        d="M217 79q-6-48-55-52 14 52 55 52M217 79q24-38 68-26-15 28-68 26"
      ></path>

      <ellipse
        fill="var(--coast-art-ff8524)"
        cx="151"
        cy="161"
        rx="57"
        ry="51"
      ></ellipse>
      <path
        fill="var(--coast-art-f54a0e)"
        d="M165 112c62 11 60 96-14 100-22-1-42-14-47-24q72 14 61-76Z"
      ></path>
      <path
        fill="var(--coast-art-095f4e)"
        d="M146 111q-20-39-66-30 18 36 66 30"
      ></path>
      <path
        fill="var(--coast-art-199a5d)"
        d="M146 111q11-30 43-29-4 30-43 29"
      ></path>
      <path
        stroke="var(--coast-art-ffe77a)"
        strokeLinecap="round"
        strokeWidth="5"
        d="M117 137q6-8 12-8M205 95l-4 3"
      ></path>
      <path
        fill="var(--coast-art-ffa509)"
        d="M0 177l276 38 124-33v78H0Z"
      ></path>
      <path
        fill="var(--coast-art-ffe258)"
        d="M0 172l276 36 124-31v13l-124 31L0 185Z"
      ></path>
      <path fill="var(--coast-art-ef5f0e)" d="M276 221l124-31v70H276Z"></path>
      <path fill="var(--coast-art-ffdf50)" d="M87 207l89 13v9l-89-13Z"></path>
    </svg>
  ),
  Down: (
    <svg
      className="ic ic-chevron-down"
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m6 9 6 6 6-6"></path>
    </svg>
  ),
  Options: (
    <svg
      className="ic ic-sliders-horizontal"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M10 5H3"></path>
      <path d="M12 19H3"></path>
      <path d="M14 3v4"></path>
      <path d="M16 17v4"></path>
      <path d="M21 12h-9"></path>
      <path d="M21 19h-5"></path>
      <path d="M21 5h-7"></path>
      <path d="M8 10v4"></path>
      <path d="M8 12H3"></path>
    </svg>
  ),
  Bookmark: (
    <svg
      className="ic ic-bookmark"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2." +
          "578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a" +
          "2 2 0 0 1 2-2z"
        }
      ></path>
    </svg>
  ),
  Study: (
    <svg
      className="ic ic-ellipsis"
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="1"></circle>
      <circle cx="19" cy="12" r="1"></circle>
      <circle cx="5" cy="12" r="1"></circle>
    </svg>
  ),
  LinePlay: (
    <svg
      className="ic ic-play"
      aria-hidden="true"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .0" +
          "03 3.458l-12 7A2 2 0 0 1 5 19z"
        }
      ></path>
    </svg>
  ),
  Finish: (
    <svg
      className="ic ic-check"
      aria-hidden="true"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20 6 9 17l-5-5"></path>
    </svg>
  ),

  SkipPrevious: (
    <svg
      aria-hidden="true"
      width="23"
      height="23"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          "M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029" +
          " 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432z"
        }
      />
      <path d="M3 20V4" />
    </svg>
  ),
  SkipNext: (
    <svg
      aria-hidden="true"
      width="23"
      height="23"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 4v16" />
      <path
        d={
          "M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1" +
          ".715l9.997-5.998a2 2 0 0 0 .003-3.432z"
        }
      />
    </svg>
  ),
  ReplayOne: (
    <svg
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m17 2 4 4-4 4" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
      <path d="M11 10h1v4" />
    </svg>
  ),
  Play: (
    <svg
      className="ic ic-play"
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .0" +
          "03 3.458l-12 7A2 2 0 0 1 5 19z"
        }
      ></path>
    </svg>
  ),
  Close: (
    <svg
      className="ic ic-x"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 6 6 18"></path>
      <path d="m6 6 12 12"></path>
    </svg>
  ),
  Undo: (
    <svg
      className="ic ic-undo-2"
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 14 4 9l5-5"></path>
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"></path>
    </svg>
  ),
  Speaker: (
    <svg
      className="ic ic-volume-2"
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 " +
          "1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2." +
          "416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 " +
          "0 11 19.298z"
        }
      ></path>
      <path d="M16 9a5 5 0 0 1 0 6"></path>
      <path d="M19.364 18.364a9 9 0 0 0 0-12.728"></path>
    </svg>
  ),
  Details: (
    <svg
      className="ic ic-book-open"
      aria-hidden="true"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 5v16"></path>
      <path
        d={
          "M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3." +
          "002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a" +
          "2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z"
        }
      ></path>
    </svg>
  ),
  StreakArt: (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="400"
      height="186"
      viewBox="0 0 400 186"
      fill="none"
      preserveAspectRatio="xMidYMin slice"
    >
      <path d="M0 0H400V186H0Z" fill="var(--coast-art-c2e4ff)"></path>
      <circle cx="123" cy="70" r="40" fill="var(--coast-art-ffcd3d)"></circle>
      <path
        d={
          "M0 56Q10 42 22 47Q42 21 63 41Q82 35 93 53H123L65 57H" +
          "0M174 29L203 24Q215 7 235 18Q258 -6 277 22L312 25Z M" +
          "0 70L69 67L38 72Z"
        }
        fill="var(--coast-art-e9f6ff)"
      ></path>
      <path
        d="M0 80L24 72L55 79L72 78L111 94L146 89L175 97L219 93L238 111H0Z"
        fill="var(--coast-art-80beff)"
      ></path>
      <path
        d="M0 84L34 89L48 96L91 104L100 114H0Z"
        fill="var(--coast-art-337efd)"
      ></path>
      <path d="M0 104H400V186H0Z" fill="var(--coast-art-337efd)"></path>
      <path
        d={
          "M0 104H205L134 109H79L216 111L153 115L192 116L128 12" +
          "3L44 120L86 117L20 115L75 111L0 109Z"
        }
        fill="var(--coast-art-80beff)"
      ></path>
      <path d="M0 161l29 -1 -21 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M66 119l22 -1 -16 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M251 158l30 -1 -22 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M147 165l38 -1 -28 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M89 136l30 -1 -22 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M113 107l5 -1 -3 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M60 174l36 -1 -27 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M84 165l24 -1 -18 3Z" fill="var(--coast-art-80beff)"></path>
      <path d="M150 138l29 -1 -21 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M103 151l29 -1 -21 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M233 114l44 -1 -33 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M88 161l14 -1 -10 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M354 126l8 -1 -6 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M49 107l19 -1 -14 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M316 166l21 -1 -15 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M53 162l19 -1 -14 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M124 121l30 -1 -22 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M131 165l29 -1 -21 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M51 153l4 -1 -3 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M386 149l43 -1 -32 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M85 136l42 -1 -31 1Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M109 114l29 -1 -21 3Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M379 130l45 -1 -33 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M351 119l10 -1 -7 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M6 177l38 -1 -28 1Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M156 173l34 -1 -25 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M327 118l47 -1 -35 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M100 138l37 -1 -27 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M110 139l44 -1 -33 3Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M57 172l25 -1 -18 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M249 106l11 -1 -8 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M144 121l43 -1 -32 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M88 121l15 -1 -11 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M260 164l35 -1 -26 3Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M189 146l48 -1 -36 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M37 162l21 -1 -15 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M57 172l14 -1 -10 3Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M334 177l35 -1 -26 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M166 120l17 -1 -12 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M180 122l37 -1 -27 3Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M249 129l44 -1 -33 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M174 182l39 -1 -29 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M125 178l36 -1 -27 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M273 127l33 -1 -24 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M353 175l48 -1 -36 1Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M322 111l16 -1 -12 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M91 182l34 -1 -25 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M294 176l5 -1 -3 3Z" fill="var(--coast-art-80beff)"></path>
      <path d="M241 160l29 -1 -21 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M202 127l23 -1 -17 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M53 169l20 -1 -15 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M161 164l23 -1 -17 1Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M107 115l23 -1 -17 2Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M172 122l19 -1 -14 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M326 108l42 -1 -31 3Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M73 166l33 -1 -24 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M149 179l6 -1 -4 3Z" fill="var(--coast-art-1052d3)"></path>
      <path d="M69 164l11 -1 -8 2Z" fill="var(--coast-art-e9f6ff)"></path>
      <path d="M289 113l49 -1 -36 2Z" fill="var(--coast-art-80beff)"></path>
      <path d="M386 164l8 -1 -6 1Z" fill="var(--coast-art-80beff)"></path>
      <path d="M373 139l43 -1 -32 1Z" fill="var(--coast-art-1052d3)"></path>
      <path
        d="M137 126L135 95L113 126Z M141 125L140 103L151 125Z"
        fill="var(--coast-art-ffffff)"
      ></path>
      <path d="M112 128H153L145 133H121Z" fill="var(--coast-art-072f87)"></path>
      <path
        d="M138 94V128"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path d="M112 135H148L127 138H99Z" fill="var(--coast-art-1052d3)"></path>
      <path
        d={
          "M169 129L183 116L211 112L222 99L252 86L281 82L289 77" +
          "L316 78L346 64L384 69L400 63V186H301L293 167L252 160" +
          "L251 141L225 138L208 131Z"
        }
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d={
          "M170 126L190 113L224 104L242 91L269 85L296 75L317 76" +
          "L348 61L400 53V98L340 111L328 123L312 113L284 139L27" +
          "8 128L274 146L252 136L262 105L234 134L241 112L216 12" +
          "3L222 112L190 126Z"
        }
        fill="var(--coast-art-1052d3)"
      ></path>
      <path
        d={
          "M180 119L223 101L254 85L313 75L354 59L400 53V64L343 " +
          "71L302 88L253 91L233 104L209 109Z"
        }
        fill="var(--coast-art-337efd)"
      ></path>
      <path
        d={
          "M230 92V79L245 68L263 77V85Z M268 83L274 37H288L295 " +
          "79Z M274 32H288V24H274Z"
        }
        fill="var(--coast-art-ffffff)"
      ></path>
      <path
        d="M280 37H288L294 79L282 80Z M246 71L263 77V86L246 90Z"
        fill="var(--coast-art-80beff)"
      ></path>
      <path
        d={
          "M225 80L241 67L262 65L271 77L246 78L240 72L232 80Z M" +
          "273 45H289L290 54H272Z M270 24L281 15L292 24Z"
        }
        fill="var(--coast-art-ff6036)"
      ></path>
      <path
        d={
          "M273 32V24H276V32H285V24H289V32H293V36H269V32Z M275 " +
          "80V70H280V80Z M235 91V83H239V90Z M252 81H257V85H252Z"
        }
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M281 16V11M278 61V63M279 41V42"
        stroke="var(--coast-art-072f87)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M307 82q-6 -3 -1 -27q8 27 1 27"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M315 79q-6 -3 -1 -30q8 30 1 30"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M323 76q-6 -3 -1 -34q8 34 1 34"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M360 67q-6 -3 -1 -31q8 31 1 31"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M368 66q-6 -3 -1 -18q8 18 1 18"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M379 66q-6 -3 -1 -23q8 23 1 23"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M210 108q-6 -3 -1 -15q8 15 1 15"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M218 107q-6 -3 -1 -15q8 15 1 15"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d="M202 111q-6 -3 -1 -23q8 23 1 23"
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d={
          "M0 140L21 147L33 160L62 157L78 169L116 186H0Z M224 1" +
          "86L261 167L287 170L303 159L324 153L347 129L400 115V1" +
          "86Z"
        }
        fill="var(--coast-art-072f87)"
      ></path>
      <path
        d={
          "M22 163L71 167L47 170L80 178L91 186H0V171Z M320 153L" +
          "356 124L400 108V125L380 128L345 155L377 121Z"
        }
        fill="var(--coast-art-1052d3)"
      ></path>
      <path
        d="M164 52q12 0 12 5q3 -6 12 -7"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M189 41q8 0 8 5q3 -6 8 -7"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M199 57q6 0 6 5q3 -6 6 -7"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
      <path
        d="M69 21q7 0 7 5q3 -6 7 -7"
        stroke="var(--coast-art-072f87)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      ></path>
    </svg>
  ),
  Flame: (
    <svg
      className="ic ic-flame"
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={
          "M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1" +
          " 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4"
        }
      ></path>
    </svg>
  ),
  Check: (
    <svg
      className="ic ic-check"
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20 6 9 17l-5-5"></path>
    </svg>
  ),
  Expand: (
    <svg
      className="ic ic-chevron-down"
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m6 9 6 6 6-6"></path>
    </svg>
  ),
  Table: (
    <svg
      className="ic ic-table"
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3v18"></path>
      <rect width="18" height="18" x="3" y="3" rx="2"></rect>
      <path d="M3 9h18"></path>
      <path d="M3 15h18"></path>
    </svg>
  ),
};
const recordCover = cloneElement(drawings.Harbor, {
  preserveAspectRatio: "xMaxYMid slice",
});
export function Glyph({
  name,
}: {
  name: keyof typeof drawings | "RecordCover";
}) {
  if (name === "RecordCover") return recordCover;
  return drawings[name];
}
