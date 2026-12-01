# tools/

渗透工具集目录（**工具本体不随源码仓分发**，随发行资产提供；放入对应子目录即可，镜像构建时整体拷入 `/app/tools`）。

| 子目录 | 内容 | 镜像内包装命令 |
|---|---|---|
| `dict/` | 字典（rockyou / 10k / 100k / 自定义），`resolveDictFile` 与 dictgen 的缺省来源 | — |
| `java/` | ysoserial、JNDIExploit（JDK 8 运行） | `ysoserial` / `jndiexploit` |
| `dotnet/` | dnSpyEx、de4dot、ysoserial.net（Linux 用 mono） | `dnspy` / `de4dot` / `ysoserial-net` |
| `android/` | jadx、apktool、dex2jar、frida | `jadx` / `apktool` / `dex2jar` |
| `php/` | PHPGGC、php-closure | `phpggc` / `php-closure` |
| `sidecar/` | fd / rg（随包旁挂，免联网下载） | 直接 PATH |

各子目录 `README.md` 说明工具清单与许可证归属；`sample-*` 为占位示例。
