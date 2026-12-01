//! 문서 옆에 클립보드 이미지를 PNG로 배타 생성한다 (SPEC §6.4).
use crate::{commands::CmdError, paths, save};
use std::path::Path;

pub fn store(root: &Path, path: &Path, image: arboard::ImageData<'_>, stamp: &str) -> save::Result<String> {
    if !(1..=8192).contains(&image.width) || !(1..=8192).contains(&image.height) {
        return Err(CmdError::new("TooLarge", "이미지는 가로·세로 각각 8192픽셀까지 붙여넣을 수 있습니다"));
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, image.width as u32, image.height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let err = |e: png::EncodingError| CmdError::new("IoError", format!("PNG 변환 실패: {e}"));
        let mut writer = encoder.write_header().map_err(err)?;
        writer.write_image_data(&image.bytes).map_err(err)?;
        writer.finish().map_err(err)?;
    }
    if bytes.len() > 50 * 1024 * 1024 { return Err(CmdError::new("TooLarge", "PNG가 50MB를 넘습니다")); }
    let dir = paths::assets_dir(root, path)?;
    let stem: String = path.file_stem().unwrap_or_default().to_string_lossy().chars()
        .map(|c| if c.is_alphanumeric() || c == '-' { c } else { '_' }).take(48).collect();
    for n in 1.. {
        let name = format!("{stem}-{stamp}-{n}.png");
        match save::write_new(&dir.join(&name), &bytes) {
            Ok(()) => return Ok(format!("![이미지](./assets/{name})")),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!()
}
