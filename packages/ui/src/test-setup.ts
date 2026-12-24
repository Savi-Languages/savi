// Headroom for `pnpm test`, which runs every suite at once. A view test that
// takes 100ms alone took 5-7s when the Rust suites were compiling beside it,
// and failed on the 5s default rather than on anything it asserts: a run
// went red one time in three with nothing wrong. A real hang still fails.
import { configure } from "@testing-library/dom";

// `findBy…` gives up after 1s by default, which under the same load reads
// as "the button never appeared".
configure({ asyncUtilTimeout: 4000 });
