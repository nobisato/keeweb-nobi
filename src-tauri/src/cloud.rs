//! OneDrive (Microsoft Graph) and Google Drive file access.
//! Errors are short codes the interface translates: offline, auth, conflict, not-found.
use crate::config::Provider;
use reqwest::{Client, RequestBuilder, Response};
use serde::{Deserialize, Serialize};
use url::Url;

pub struct Api<'a> {
    pub http: &'a Client,
    pub base: String,
    pub token: String,
    pub provider: Provider,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub folder: bool,
}

#[derive(Deserialize)]
struct GraphItem {
    id: String,
    name: String,
    #[serde(rename = "eTag")]
    etag: Option<String>,
    folder: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct GraphPage {
    value: Vec<GraphItem>,
    #[serde(rename = "@odata.nextLink")]
    next: Option<String>,
}

#[derive(Deserialize)]
struct DriveFile {
    name: String,
    #[serde(rename = "headRevisionId")]
    rev: Option<String>,
}

pub fn default_base(p: Provider) -> &'static str {
    match p {
        Provider::OneDrive => "https://graph.microsoft.com/v1.0",
        Provider::GDrive => "https://www.googleapis.com",
    }
}

/// Far above any real vault; stops a hostile server from filling the memory.
const MAX_DOWNLOAD: usize = 100 * 1024 * 1024;

async fn send(req: RequestBuilder) -> Result<Response, String> {
    let res = req.send().await.map_err(|_| "offline")?;
    match res.status().as_u16() {
        200..=299 => Ok(res),
        401 => Err("auth".into()),
        403 => Err("denied".into()),
        404 | 410 => Err("not-found".into()),
        409 | 412 => Err("conflict".into()),
        423 => Err("locked".into()),
        429 | 500..=599 => Err("offline".into()),
        s => Err(format!("http-{s}")),
    }
}

impl Api<'_> {
    fn url(&self, segments: &[&str]) -> Url {
        let mut u = Url::parse(&self.base).expect("valid base");
        // Pushing segments escapes IDs, so one cannot change the path.
        u.path_segments_mut().expect("http url").pop_if_empty().extend(segments);
        u
    }

    fn file_url(&self, id: &str) -> Url {
        match self.provider {
            Provider::OneDrive => self.url(&["me", "drive", "items", id]),
            Provider::GDrive => self.url(&["drive", "v3", "files", id]),
        }
    }

    /// Name and current revision.
    pub async fn stat(&self, id: &str) -> Result<(String, String), String> {
        let req = self.http.get(self.file_url(id)).bearer_auth(&self.token);
        match self.provider {
            Provider::OneDrive => {
                let i: GraphItem = send(req).await?.json().await.map_err(|_| "offline")?;
                Ok((i.name, i.etag.ok_or("bad-reply")?))
            }
            Provider::GDrive => {
                let req = req.query(&[("fields", "name,headRevisionId")]);
                let f: DriveFile = send(req).await?.json().await.map_err(|_| "offline")?;
                Ok((f.name, f.rev.ok_or("bad-reply")?))
            }
        }
    }

    /// The revision is read first: if the file changes in between, the next save sees a conflict and merges.
    pub async fn download(&self, id: &str) -> Result<(Vec<u8>, String), String> {
        let (_, rev) = self.stat(id).await?;
        let req = match self.provider {
            Provider::OneDrive => self.http.get(self.url(&["me", "drive", "items", id, "content"])),
            Provider::GDrive => self.http.get(self.file_url(id)).query(&[("alt", "media")]),
        };
        let mut res = send(req.bearer_auth(&self.token)).await?;
        let mut data = vec![];
        while let Some(part) = res.chunk().await.map_err(|_| "offline")? {
            if data.len() + part.len() > MAX_DOWNLOAD {
                return Err("too-large".into());
            }
            data.extend_from_slice(&part);
        }
        Ok((data, rev))
    }

    /// Writes only if the file is still at `rev`. Returns the new revision.
    pub async fn upload(&self, id: &str, data: Vec<u8>, rev: &str) -> Result<String, String> {
        // Drive v3 has no conditional write, so check right before sending. For OneDrive this backs up If-Match.
        if self.stat(id).await?.1 != rev {
            return Err("conflict".into());
        }
        match self.provider {
            Provider::OneDrive => {
                let req = self
                    .http
                    .put(self.url(&["me", "drive", "items", id, "content"]))
                    .bearer_auth(&self.token)
                    .header("If-Match", rev)
                    .header("Content-Type", "application/octet-stream")
                    .body(data);
                let i: GraphItem = send(req).await?.json().await.map_err(|_| "offline")?;
                i.etag.ok_or_else(|| "bad-reply".into())
            }
            Provider::GDrive => {
                let req = self
                    .http
                    .patch(self.url(&["upload", "drive", "v3", "files", id]))
                    .query(&[("uploadType", "media"), ("fields", "name,headRevisionId")])
                    .bearer_auth(&self.token)
                    .header("Content-Type", "application/octet-stream")
                    .body(data);
                let f: DriveFile = send(req).await?.json().await.map_err(|_| "offline")?;
                f.rev.ok_or_else(|| "bad-reply".into())
            }
        }
    }

    /// Folders and vaults in a OneDrive folder. Google Drive uses its own picker instead.
    pub async fn list(&self, folder: Option<&str>) -> Result<Vec<Item>, String> {
        let mut next = Some(match folder {
            Some(id) => self.url(&["me", "drive", "items", id, "children"]),
            None => self.url(&["me", "drive", "root", "children"]),
        });
        let origin = next.as_ref().map(Url::origin);
        let mut out = vec![];
        while let Some(url) = next.take() {
            let page: GraphPage =
                send(self.http.get(url).bearer_auth(&self.token)).await?.json().await.map_err(|_| "offline")?;
            out.extend(page.value.into_iter().filter_map(|i| {
                let folder = i.folder.is_some();
                (folder || i.name.to_lowercase().ends_with(".kdbx")).then_some(Item { id: i.id, name: i.name, folder })
            }));
            // The token must not follow a link to another host.
            next = page.next.and_then(|n| Url::parse(&n).ok()).filter(|u| Some(u.origin()) == origin);
        }
        out.sort_by_key(|i| (!i.folder, i.name.to_lowercase()));
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use wiremock::matchers::{bearer_token, body_bytes, header, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn api<'a>(http: &'a Client, s: &MockServer, provider: Provider) -> Api<'a> {
        Api { http, base: s.uri(), token: "T".into(), provider }
    }

    #[tokio::test]
    async fn onedrive_round_trip_and_conflict() {
        let s = MockServer::start().await;
        Mock::given(method("GET")).and(path("/me/drive/items/A!1")).and(bearer_token("T"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"id":"A!1","name":"v.kdbx","eTag":"\"e1\""})))
            .mount(&s).await;
        Mock::given(method("GET")).and(path("/me/drive/items/A!1/content"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"data".to_vec())).mount(&s).await;
        Mock::given(method("PUT")).and(path("/me/drive/items/A!1/content")).and(header("If-Match", "\"e1\"")).and(body_bytes(b"new"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"id":"A!1","name":"v.kdbx","eTag":"\"e2\""})))
            .mount(&s).await;
        Mock::given(method("PUT")).and(header("If-Match", "\"e0\""))
            .respond_with(ResponseTemplate::new(412)).mount(&s).await;
        let http = Client::new();
        let a = api(&http, &s, Provider::OneDrive);
        assert_eq!(a.download("A!1").await.unwrap(), (b"data".to_vec(), "\"e1\"".into()));
        assert_eq!(a.upload("A!1", b"new".to_vec(), "\"e1\"").await.unwrap(), "\"e2\"");
        assert_eq!(a.upload("A!1", b"new".to_vec(), "\"e0\"").await.unwrap_err(), "conflict");
        assert_eq!(a.stat("../../x").await.unwrap_err(), "not-found");
    }

    #[tokio::test]
    async fn gdrive_refuses_to_overwrite_a_newer_file() {
        let s = MockServer::start().await;
        Mock::given(method("GET")).and(path("/drive/v3/files/F"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"name":"v.kdbx","headRevisionId":"r2"})))
            .mount(&s).await;
        Mock::given(method("PATCH")).and(path("/upload/drive/v3/files/F")).and(query_param("uploadType", "media"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"name":"v.kdbx","headRevisionId":"r3"})))
            .expect(1).mount(&s).await;
        let http = Client::new();
        let a = api(&http, &s, Provider::GDrive);
        assert_eq!(a.upload("F", vec![1], "r1").await.unwrap_err(), "conflict");
        assert_eq!(a.upload("F", vec![1], "r2").await.unwrap(), "r3");
    }

    #[tokio::test]
    async fn listing_filters_and_stays_on_host() {
        let s = MockServer::start().await;
        Mock::given(method("GET")).and(path("/me/drive/root/children"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "value": [{"id":"1","name":"b.KDBX"},{"id":"2","name":"photo.jpg"},{"id":"3","name":"Docs","folder":{}}],
                "@odata.nextLink": "https://evil.example/steal"})))
            .mount(&s).await;
        let http = Client::new();
        let l = api(&http, &s, Provider::OneDrive).list(None).await.unwrap();
        assert_eq!(l.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), ["Docs", "b.KDBX"]);
    }

    #[tokio::test]
    async fn no_connection_is_offline() {
        let http = Client::new();
        let a = Api { http: &http, base: "http://127.0.0.1:1".into(), token: "T".into(), provider: Provider::OneDrive };
        assert_eq!(a.stat("x").await.unwrap_err(), "offline");
    }
}
