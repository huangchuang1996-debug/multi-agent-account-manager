//! Local export only. The renderer never receives an arbitrary input path or URL.
use super::*;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use tauri::Manager;

fn paragraph(text: &str, size: u32, color: &str, bold: bool) -> String {
  let weight = if bold { "<w:b/>" } else { "" };
  let before = if bold { 180 } else { 0 };
  text.lines().map(|line|{
 let clean:String=line.chars().filter(|&c|c>=' '&&c!='\u{fffe}'&&c!='\u{ffff}').collect();
 let safe=clean.replace('&',"&amp;").replace('<',"&lt;").replace('>',"&gt;");
 format!(r#"<w:p><w:pPr><w:spacing w:before="{before}" w:after="96" w:line="330" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:eastAsia="PingFang SC"/>{weight}<w:color w:val="{color}"/><w:sz w:val="{size}"/></w:rPr><w:t xml:space="preserve">{safe}</w:t></w:r></w:p>"#)
 }).collect()
}

fn docx(body: &str) -> Result<Vec<u8>, String> {
  let xml = format!(
    r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:left="1200" w:bottom="1080" w:right="1200"/></w:sectPr></w:body></w:document>"#
  );
  let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
  for (name, content) in [
    (
      "[Content_Types].xml",
      r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
    ),
    (
      "_rels/.rels",
      r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#,
    ),
    ("word/document.xml", xml.as_str()),
  ] {
    archive
      .start_file(name, zip::write::SimpleFileOptions::default())
      .map_err(|e| e.to_string())?;
    archive.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
  }
  Ok(archive.finish().map_err(|e| e.to_string())?.into_inner())
}

fn write_report(dir: &Path, tools: &Path, body: &str) -> Result<String, String> {
  let bytes = docx(body)?;
  std::fs::create_dir(dir).map_err(|e| e.to_string())?;
  let src = dir.join("折光复盘.docx");
  let out = dir.join("折光复盘.pdf");
  std::fs::write(&src, bytes).map_err(|e| e.to_string())?;
  let mut header = [0; 5];
  let ok = std::process::Command::new(tools.join("node"))
    .arg(tools.join("node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js"))
    .args(["convert", "--input"])
    .arg(&src)
    .arg("--output")
    .arg(&out)
    .args(["--timeout-ms", "45000"])
    .current_dir(dir)
    .env_clear()
    .env("HOME", dir)
    .env("PATH", "/usr/bin:/bin")
    .env("LANG", "zh_CN.UTF-8")
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::null())
    .status()
    .is_ok_and(|s| s.success())
    && std::fs::File::open(&out)
      .and_then(|mut f| f.read_exact(&mut header))
      .is_ok()
    && &header == b"%PDF-";
  let message = if ok {
    "已导出文档和 PDF"
  } else {
    "已导出文档，本机 PDF 转换不可用"
  };
  Ok(format!("{message} · {}", dir.display()))
}

impl SessionManager {
  pub async fn export_decision_report(&self, app: &AppHandle, id: &str) -> Result<String, String> {
    let (body, tools) = {
      let l = self.inner.lock().await;
      let r = l
        .store
        .decisions
        .iter()
        .find(|r| r.id == id)
        .ok_or("事项不存在")?;
      let c = r.cycle.as_ref().ok_or("尚未派单")?;
      if !locked_actor(&l).can_administer() || c.actor != locked_actor_key(&l) || c.phase != Phase::Reviewed {
        return Err("仅原拍板人可导出已复盘的事项".into());
      }
      let group = l
        .store
        .group_chats
        .iter()
        .find(|g| g.id == c.plan.group_id)
        .ok_or("原项目不存在")?;
      let mut body = paragraph(
        &format!("折光    /    项目复盘      ·      {}", group.name),
        21,
        "216B71",
        true,
      );
      body += &paragraph(&r.brief.title, 36, "1C2752", true);
      let evidence = match c.evidence {
        Evidence::SampleChecked => "独立样例已复算，仅供验收",
        Evidence::OperatorChecked => "原拍板人已确认核对原始凭证",
        Evidence::Reported => "成员自述，未经原始凭证核实",
      };
      body += &paragraph(&format!("{evidence} · {} · 观察 {} 小时", c.plan.metric, c.plan.hours),
        20, "216B71", true);
      let mut section = |title: &str, content: &str| {
        body += &paragraph(title, 24, "424EC0", true);
        body += &paragraph(content, 21, "27354E", false);
      };
      section(
        "01    拍板方案",
        &format!("{}\n{}", r.brief.evidence, r.brief.proposal),
      );
      section(
        &format!("02    执行凭证    ·    {}", c.executor_label),
        &c.receipt,
      );
      section(&format!("03    效果复盘    ·    {}", c.reviewer_label), &c.review);
      if let Some(n) = l
        .store
        .decisions
        .iter()
        .find(|n| n.id == c.next_id && n.group_id.as_ref() == Some(&c.plan.group_id))
      {
        let status = if n
          .history
          .last()
          .is_none_or(|h| matches!(h.result, DecisionResult::Hold | DecisionResult::Reopen))
        {
          "待拍板"
        } else {
          "已处理"
        };
        section(
          &format!("04    下一轮建议    ·    {status}"),
          &format!(
            "{}\n{}\n{}\n{}",
            n.brief.title, n.brief.proposal, n.brief.impact, n.brief.question
          ),
        );
      }
      if c.plan.hours == 0 {
        body += &paragraph(
          "仅供流程验收    /    虚构数据，不代表门店实际经营效果",
          18,
          "216B71",
          true,
        );
      }
      (body, l.app_data_dir.join("tools/office-0.2.5"))
    };
    let dir = app
      .path()
      .download_dir()
      .map_err(|e| e.to_string())?
      .join(format!("折光复盘-{}", Uuid::new_v4()));
    tauri::async_runtime::spawn_blocking(move || write_report(&dir, &tools, &body))
      .await
      .map_err(|e| e.to_string())?
  }
}

#[cfg(test)]
#[test]
fn report_is_text_only() {
  let xml = paragraph("<&>\u{0}测试", 22, "112233", false);
  assert!(xml.contains("&lt;&amp;&gt;测试"));
  let bytes = docx(&xml).unwrap();
  let zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
  assert_eq!(zip.len(), 3);
}
