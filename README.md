# aShellYou Website 🌐

> The official promotional website for **[aShell You](https://github.com/DP-Hridayan/aShellYou)** - A Material You designed app for your ADB needs.

## Overview 🚀

This repository hosts the source code for the official **aShell You** website. The site is designed to showcase the app's modern Material You interface, powerful features, and seamless user experience.

**Live Demo:** [https://ashellyou.com](https://ashellyou.com)

## Tech Stack 🛠️

- **HTML5**: Semantic markup for better accessibility and SEO.
- **CSS3**: Variables, Flexbox, Grid, and keyframe animations (Mobile-First approach).
- **JavaScript (ES6+)**: Vanilla JS for lightweight interactivity and DOM manipulation.
- **GitHub Pages**: Automated deployment and hosting.

## Local Development 💻

To run this project locally on your machine:

1. **Clone the repository**
   ```bash
   git clone https://github.com/ashellyou/ashellyou.github.io.git
   cd ashellyou.github.io
   ```

2. **Rebuild localized pages (after editing `src/index.template.html` or `locales/*.json`)**
   ```bash
   node scripts/build-i18n.mjs
   ```

3. **Start a local server**
   You can use any static file server. For example, with `http-server`:
   ```bash
   # Install if not present
   npm install -g http-server
   
   # Run the server
   http-server -p 8080
   ```

4. **Open in browser**
   Navigate to `http://localhost:8080` to view the changes.

## Localization (Crowdin) 🌍

Website copy lives in [`locales/en.json`](locales/en.json) and is compiled into static per-locale pages (`/` for English, `/<lang>/` for translated languages meeting the coverage threshold in [`locales/config.json`](locales/config.json)) by `scripts/build-i18n.mjs`.

- **Crowdin config**: [`crowdin.yml`](crowdin.yml) uploads `/locales/en.json` to `/website/en.json` on Crowdin and downloads translations to `/locales/<lang>.json`.
- **Automated workflows**:
  - `.github/workflows/crowdin.yml` uploads source strings (`locales/en.json`) and local translation updates to Crowdin.
  - `.github/workflows/crowdin_download.yml` downloads website translations daily (or on manual dispatch with optional language / approved-only filters), validates formatting, summarizes Crowdin progress, and updates `l10n_crowdin_translations`.
  - `.github/workflows/build-i18n.yml` runs tests and rebuilds localized pages on `main`.
- **Check translation status**:
  ```bash
  node scripts/crowdin-status.mjs
  ```
  Set `CROWDIN_PROJECT_ID` and `CROWDIN_PERSONAL_TOKEN` to include live Crowdin translation/approval percentages for `/website/en.json`, or pass `--ref origin/l10n_crowdin_translations` to inspect downloaded translations on the PR branch.

## Contributing 🤝

Contributions specifically for the website are welcome! If you find a bug or have a suggestion for improving the site:

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

## License 📄

This project is licensed under the Apache-2.0 License - see the [LICENSE](LICENSE) file for details.

---
*Designed and developed by [DP Hridayan](https://github.com/DP-Hridayan)*
