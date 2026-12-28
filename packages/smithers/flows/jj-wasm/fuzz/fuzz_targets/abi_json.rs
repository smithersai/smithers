#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    flows_jj_fuzz::run_abi_case(data);
});
