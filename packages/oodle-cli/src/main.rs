#![allow(clippy::too_many_arguments, dead_code)]

mod algorithm;
mod decoder;
mod ooz;

use ooz::Extractor;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::process;

fn read_u32_le_opt<R: Read>(reader: &mut R) -> io::Result<Option<u32>> {
    let mut buf = [0u8; 4];
    match reader.read_exact(&mut buf) {
        Ok(()) => Ok(Some(u32::from_le_bytes(buf))),
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => Ok(None),
        Err(e) => Err(e),
    }
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = BufWriter::new(stdout.lock());

    loop {
        let Some(comp_len) = (match read_u32_le_opt(&mut reader) {
            Ok(v) => v,
            Err(err) => {
                eprintln!("read comp_len error: {err}");
                process::exit(1);
            }
        }) else {
            break;
        };

        let mut uncomp_buf = [0u8; 4];
        if let Err(err) = reader.read_exact(&mut uncomp_buf) {
            eprintln!("read uncomp_len error: {err}");
            process::exit(1);
        }
        let uncomp_len = u32::from_le_bytes(uncomp_buf) as usize;
        let comp_size = comp_len as usize;

        if comp_size > 64 * 1024 * 1024 || uncomp_len > 64 * 1024 * 1024 {
            eprintln!("chunk size out of bounds");
            process::exit(1);
        }

        let mut comp_data = vec![0u8; comp_size];
        if let Err(err) = reader.read_exact(&mut comp_data) {
            eprintln!("read compressed payload error: {err}");
            process::exit(1);
        }

        let mut out_data = vec![0u8; uncomp_len];
        let mut extractor = Extractor::new();
        let written = match extractor.read_from_slice(&comp_data, &mut out_data) {
            Ok(n) => n,
            Err(err) => {
                eprintln!("oodle decompress error: {err:?}");
                process::exit(2);
            }
        };

        if let Err(err) = writer.write_all(&(written as u32).to_le_bytes()) {
            eprintln!("write out_len error: {err}");
            process::exit(1);
        }
        if let Err(err) = writer.write_all(&out_data[..written]) {
            eprintln!("write payload error: {err}");
            process::exit(1);
        }
    }

    if let Err(err) = writer.flush() {
        eprintln!("flush stdout error: {err}");
        process::exit(1);
    }
}
