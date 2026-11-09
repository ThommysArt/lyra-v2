use sha2::{Digest, Sha256};
fn main() {
    let input = vec![0x63; 128 * 1024 * 1024];
    for name in ["previous-sha2", "ring-asm"] {
        let start = std::time::Instant::now();
        for _ in 0..3 {
            let digest = if name == "previous-sha2" {
                Sha256::digest(&input).to_vec()
            } else {
                ring::digest::digest(&ring::digest::SHA256, &input)
                    .as_ref()
                    .to_vec()
            };
            std::hint::black_box(digest);
        }
        println!("{name}: {:.1} MiB/s", 384.0 / start.elapsed().as_secs_f64());
    }
}
