//! Literal secret redaction across journal chunk boundaries.
#[derive(Default)]
pub struct Redactor {
    values: Vec<String>,
    pending: String,
}
impl Redactor {
    pub fn new(mut values: Vec<String>) -> Self {
        values.retain(|s| !s.is_empty());
        values.sort_by_key(|s| std::cmp::Reverse(s.len()));
        values.dedup();
        Self {
            values,
            pending: String::new(),
        }
    }
    pub fn complete(&self, text: &str) -> String {
        let mut result = String::new();
        let mut at = 0;
        while at < text.len() {
            if let Some(value) = self
                .values
                .iter()
                .find(|value| text[at..].starts_with(value.as_str()))
            {
                result.push_str("••••");
                at += value.len();
            } else {
                let c = text[at..].chars().next().unwrap();
                result.push(c);
                at += c.len_utf8();
            }
        }
        result
    }
    pub fn push(&mut self, chunk: &str) -> String {
        if self.values.is_empty() {
            return chunk.into();
        }
        let text = format!("{}{chunk}", self.pending);
        let mut boundary = text.len();
        for value in &self.values {
            let earliest = text.len().saturating_sub(value.len().saturating_sub(1));
            for (at, _) in text.char_indices().filter(|(at, _)| *at >= earliest) {
                if at < boundary && value.starts_with(&text[at..]) {
                    boundary = at;
                    break;
                }
            }
        }
        let mut result = String::new();
        let mut at = 0;
        while at < boundary {
            if let Some(value) = self
                .values
                .iter()
                .find(|value| text[at..].starts_with(value.as_str()))
            {
                result.push_str("••••");
                at += value.len();
            } else {
                let c = text[at..].chars().next().unwrap();
                result.push(c);
                at += c.len_utf8();
            }
        }
        self.pending = text[at..].into();
        result
    }
    pub fn flush(&mut self) -> String {
        let pending = std::mem::take(&mut self.pending);
        self.complete(&pending)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_and_overlapping_unicode_secrets_are_redacted_once() {
        for split in "prefix 长的-secret suffix".char_indices().map(|(i, _)| i) {
            let mut r = Redactor::new(vec!["长的-secret".into(), "secret".into()]);
            let text = "prefix 长的-secret suffix";
            let result = format!(
                "{}{}{}",
                r.push(&text[..split]),
                r.push(&text[split..]),
                r.flush()
            );
            assert_eq!(result, "prefix •••• suffix");
        }
    }
}
