# 音源插件格式 v1

在 MusiCop 的「插件」页选择 UTF-8 JSON 清单。`catalog` 在搜索结果中提供自己的曲目，`resolver` 通过发布方维护的服务查询某首网易云曲目的授权音频。示例中的地址需换成实际服务地址。

## 清单字段

| 字段 | 内容 |
| --- | --- |
| `apiVersion` | 固定为 `1`。 |
| `type` | 曲目目录使用 `catalog`，动态音源使用 `resolver`。 |
| `id` | 全局唯一的插件 ID，最多 64 字符。使用小写字母和数字，可以用点或连字符分段。重复安装相同 ID 会替换原版本。 |
| `name` | 插件显示名称，最多 80 字符。 |
| `version` | 版本号，例如 `1.0.0`。 |

整个清单最多 512 KB。

## 曲目目录

参考 `examples/catalog-plugin.json`。在 `tracks` 中填写 1 至 200 首曲目。安装后可以按歌名、表演者、专辑或插件名搜索。

每首曲目需要 `id`、`title`、`artist` 和 `streamUrl`。曲目 ID 最多 64 字符，使用小写字母、数字、连字符和下划线，首字符为字母或数字，在插件内保持唯一。歌名和表演者各最多 160 字符。

可添加 `album`、`durationMs` 和 `lyrics`。专辑名最多 160 字符，省略时显示插件名。时长使用毫秒整数，播放时播放器会读取音频的实际时长。歌词可用纯文本或 LRC 时间标签，最多 32000 字符。JSON 中使用 `\n` 表示歌词换行。

音源使用公网域名和默认 HTTPS 端口，建议提供浏览器支持的 MP3、OGG 或 WAV。清单仅声明曲目与歌词，播放器直接连接到音频地址。发布方需要让音频可匿名访问，并承担曲目授权及音源可用性。

## 动态音源

参考 `examples/resolver-plugin.json`。`endpoint` 是发布方的公网 HTTPS 查询地址，使用默认端口，可以带路径。`mediaOrigins` 列出 1 至 16 个允许返回音频的 HTTPS 来源，每项只填写协议和域名。

查询时，MusiCop 访问 `GET /resolve?id=123`。`id` 是公开的网易云曲目编号。请求使用匿名连接，发送的业务参数只有曲目编号。服务应按编号精确查询自己维护的授权记录，并返回同一录音的音频。没有匹配时返回 HTTP `404` 或 `204`。查询和音频地址需直接响应，避免重定向。

匹配成功时返回 HTTP `200` 和 UTF-8 JSON，响应体最多 16 KB。

```json
{
  "url": "https://media.example.org/audio/123.mp3",
  "durationMs": 215000,
  "downloadAllowed": false,
  "attribution": "表演者及授权发行方",
  "licenseUrl": "https://media.example.org/licenses/123"
}
```

`url` 必须属于清单声明的媒体来源。`durationMs` 是完整音频的时长，使用正整数毫秒，允许与网易云曲目信息相差 3 秒或标注时长的 2%，取两者中较大的值。`attribution` 是可选署名，最多 320 字符。`licenseUrl` 是可选的公网 HTTPS 授权说明地址。

只有在授权条款明确允许保存副本时才设 `downloadAllowed` 为 `true`。发布方负责核对曲目编号、录音版本和授权范围。完整时长仅用于筛除明显不符的结果，发布方仍需确保曲目和录音准确。
