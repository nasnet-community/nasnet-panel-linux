<div align="center" dir="rtl">

<img src="docs/assets/readme/logo.png" alt="NasNet Panel" width="160" />

# NasNet Panel

**یک پنل وب که دستگاه لینوکسی را به روتر یا سرور VPN تبدیل می کند.**<br />
همه چیز در یک برنامه است (API با Go و پنل وب با React) و با یک دستور روی دستگاهی در خانه یا روی یک VPS نصب می شود.

[![CI](https://github.com/nasnet-community/nasnet-panel-linux/actions/workflows/ci.yml/badge.svg)](https://github.com/nasnet-community/nasnet-panel-linux/actions/workflows/ci.yml)
[![Release](https://github.com/nasnet-community/nasnet-panel-linux/actions/workflows/release.yml/badge.svg)](https://github.com/nasnet-community/nasnet-panel-linux/actions/workflows/release.yml)
[![Latest Release](https://img.shields.io/github/v/release/nasnet-community/nasnet-panel-linux?display_name=tag&sort=semver)](https://github.com/nasnet-community/nasnet-panel-linux/releases)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Go](https://img.shields.io/badge/Go-1.27%2B-00ADD8?logo=go&logoColor=white)](https://go.dev/)
[![Router: Ubuntu 24.04](https://img.shields.io/badge/Router-Ubuntu%2024.04-E95420?logo=ubuntu&logoColor=white)](docs/installation.md)
[![VPN server: Debian or Ubuntu](https://img.shields.io/badge/VPN%20server-Debian%20%7C%20Ubuntu-A81D33?logo=debian&logoColor=white)](docs/installation.md)
[![Architectures](https://img.shields.io/badge/arch-amd64%20%7C%20arm64-2496ED)](https://github.com/nasnet-community/nasnet-panel-linux/releases)

[English](README.md) - فارسی

[وب سایت](https://www.joinnasnet.com/fa/) - [امکانات](#features) - [تصویرها](#screenshots) - [نصب](#install) - [مستندات](#documentation) - [توسعه](#development) - [مجوز](#license)

</div>

---

<div dir="rtl" align="right">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/dashboard-fa-dark.webp" />
  <img src="docs/assets/readme/dashboard-fa-light.webp" alt="داشبورد NasNet Panel روی یک روتر" width="100%" />
</picture>

<a id="install"></a>

## 🚀 نصب

نصب با یک دستور انجام می شود. نصب کننده هیچ سؤالی نمی پرسد و پیش از هر تغییری، آدرس پنل و رمز عبور را نشانتان می دهد.

📡 **روتر**، روی دستگاهی در شبکه خودتان (Ubuntu 24.04):

<div dir="ltr">

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install
```

</div>

اگر نمی خواهید دستور تایپ کنید، [برنامه نصب](docs/installation.md#from-your-computer) برای macOS، Windows و Linux روتر را از روی کامپیوتر خودتان راه اندازی می کند.

☁️ **سرور VPN**، روی یک VPS (Debian یا Ubuntu):

<div dir="ltr">

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh) install --vpn-server
```

</div>

> 💡 دستور را با کاربر root یا کاربری که دسترسی sudo دارد اجرا کنید و `sudo` را جلوی آن ننویسید.

قدم های بعدی در [شروع به کار](docs/getting-started.fa.md) آمده است. برای نصب با دامنه، با Docker یا به شکل آفلاین، [راهنمای نصب](docs/installation.md) را ببینید.

<a id="features"></a>

## ✨ امکانات

<a id="screenshots"></a>

<table dir="rtl">
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/setup-fa-dark.webp" />
  <img src="docs/assets/readme/setup-fa-light.webp" alt="صفحه اول راه اندازی NasNet Panel" width="100%" />
</picture>
<p align="center"><b>راه اندازی</b><br />یک راهنما دستگاه را قدم به قدم آماده می کند.</p>
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/devices-fa-dark.webp" />
  <img src="docs/assets/readme/devices-fa-light.webp" alt="صفحه شبکه محلی با فهرست دستگاه ها" width="100%" />
</picture>
<p align="center"><b>دستگاه ها</b><br />چه دستگاه هایی به شبکه محلی وصل هستند.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/wifi-fa-dark.webp" />
  <img src="docs/assets/readme/wifi-fa-light.webp" alt="صفحه وای فای" width="100%" />
</picture>
<p align="center"><b>وای فای</b><br />پخش وای فای، یا استفاده از آن به عنوان خط اینترنت.</p>
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/server-fa-dark.webp" />
  <img src="docs/assets/readme/server-fa-light.webp" alt="داشبورد یک سرور VPN با کاربرهای آن" width="100%" />
</picture>
<p align="center"><b>سرور VPN</b><br />کاربرها و مصرفشان روی یک سرور اجاره ای.</p>
</td>
</tr>
</table>

### 📡 در نقش روتر

- 🌐 به چند خط اینترنت وصل می شود، هر چند ثانیه سلامت هر خط را می سنجد و اگر یکی قطع شود، ترافیک را به خط دیگر می برد.
- 🔒 ترافیک داخلی را مستقیم از خط داخلی می فرستد و بقیه را از طریق یک VPN مبتنی بر WireGuard. اگر VPN قطع باشد، این ترافیک منتظر می ماند و هرگز بدون VPN بیرون نمی رود.
- 🏠 شبکه محلی را اداره می کند: آدرس دهی (DHCP)، DNS و فهرست دستگاه های متصل.
- 📶 می تواند وای فای پخش کند (اکسس پوینت)، یا به وای فای دیگری وصل شود و از آن به عنوان خط اینترنت استفاده کند.
- 🔀 پورت ها را به دستگاه های داخل شبکه فوروارد می کند.
- ⏪ هر تغییر شبکه را که ظرف 90 ثانیه تأیید نکنید، خودش برمی گرداند تا یک اشتباه دسترسی شما را قطع نکند.

برای شروع، [معرفی روتر](docs/router/overview.md) را بخوانید.

### ☁️ در نقش سرور VPN

- 🚪 هسته Xray را با اینباندهای VLESS، VMess، Trojan، Shadowsocks، Hysteria2 و WireGuard، روی TLS یا REALITY اجرا می کند و برای ساختن آن ها قالب آماده دارد.
- 👥 اشتراک با سقف حجم و تاریخ انقضا می سازد. هر مشتری یک لینک می گیرد و مصرف خودش را در یک صفحه جدا می بیند.
- 🖥️ چند سرور را از یک پنل اداره می کند. هر سرور تازه (نود) با یک دستور اضافه می شود.
- 🧭 ترافیک را با قوانین مسیریابی و بالانسرها هدایت می کند. از لینک های اشتراک دیگر هم می تواند خروجی بسازد: کانفیگ ها را طبق برنامه تست می کند و سالم ها را نگه می دارد.
- 🚇 در کنار Xray، تونل SSH و پروکسی تلگرام (MTProto) هم راه می اندازد.
- 🤖 یک بات تلگرام اختیاری برای مشتری ها و مدیرها دارد.

برای شروع، صفحه های [اینباندها](docs/vpn-server/inbounds.md) و [اشتراک ها](docs/vpn-server/subscriptions.md) را بخوانید.

### 🧰 در هر دو نقش

- 🔄 خودش را به روز می کند و اگر نسخه جدید سالم بالا نیاید، به نسخه قبلی برمی گردد.
- 💾 از پایگاه داده نسخه پشتیبان می گیرد. اگر بخواهید، این کار را طبق برنامه انجام می دهد و فایل رمزگذاری شده را به تلگرام می فرستد.
- 🔔 هشدارها را به تلگرام، دیسکورد یا یک وب هوک می فرستد.
- 📊 ثبت می کند کدام مدیر چه کاری کرده است (audit log) و در صورت نیاز، برای Prometheus متریک می دهد.

> 💡 بعد از نصب، دستور `nasnet` را روی همان دستگاه اجرا کنید. به روزرسانی، پشتیبان گیری، دیدن لاگ ها و تغییر رمز عبور از منوی آن انجام می شود.

<a id="documentation"></a>

## 📚 مستندات

جز «شروع به کار»، بقیه صفحه ها فعلاً فقط به انگلیسی هستند.

- 🚀 [شروع به کار](docs/getting-started.fa.md) ([English](docs/getting-started.md))
- 📡 [روتر](docs/router/overview.md)
- ☁️ [سرور VPN](docs/vpn-server/inbounds.md)
- 🛠️ [به روزرسانی](docs/operate/updates.md)، [پشتیبان گیری](docs/operate/backup.md)، [HTTPS پنل](docs/operate/tls.md) و [مانیتورینگ](docs/operate/monitoring.md)
- 🩺 [عیب یابی](docs/operate/troubleshooting.md)
- ⚙️ [مرجع تنظیمات](docs/reference/configuration.md)

فهرست کامل صفحه ها در [docs/](docs/README.md) است.

<a id="development"></a>

## 🧑‍💻 توسعه

بخش اصلی برنامه با Go و پنل وب با React نوشته شده و نصب کننده آن یک اسکریپت bash است. برای ساختن و اجرای پروژه از روی سورس، [راهنمای توسعه](docs/development.md) و برای آشنایی با ساختار کد، [معماری](docs/reference/architecture.md) را ببینید.

<a id="license"></a>

## 📄 مجوز

این پروژه با مجوز [AGPL-3.0](./LICENSE) منتشر شده است.

</div>
