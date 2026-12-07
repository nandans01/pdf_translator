# PDF Translation Viewer

View a PDF alongside a Hindi-to-English translation of its current page. PDF rendering, text extraction, and translation happen in the browser; the original PDF is unchanged.

[Open the viewer](templates/index.html)

## Run locally

With Python installed, run the following commands in PowerShell from this folder:

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

Open [http://127.0.0.1:8000/templates/index.html](http://127.0.0.1:8000/templates/index.html) in a supported desktop Chrome or Edge browser. Press **Ctrl+C** to stop the server. Do not open the HTML file directly: browser module and worker loading may be blocked.

## Publish on GitHub Pages

1. Put this folder's contents in a GitHub repository, preserving the `templates/` and `static/` directories and the bundled PDF.js assets and licenses.
2. In the repository's **Settings > Pages**, choose **Deploy from a branch**, select the branch and its root folder, and save.
3. Once deployed, open:

   ```text
   https://<username>.github.io/<repository>/templates/index.html
   ```

The viewer does not require Python or an application server on GitHub Pages.

## How to use

Select **Open PDF** to choose a file and start the browser translator. The browser may need an internet connection to download its translation model initially. Navigate with the page controls and choose paragraph or line translation. If setup fails, use the local translation button to retry.

## Requirements and privacy

- The browser must support the built-in Translator API and Hindi-to-English translation; availability depends on the browser and device.
- PDFs may be up to 25 MB and 1,000 pages. Password-protected PDFs are not supported.
- Pages need embedded text for translation. Scanned or image-only pages can be viewed, but OCR is not supported. Pages with more than 50,000 extracted characters cannot be translated.
- The PDF is read in browser memory and is not uploaded by the viewer. Extracted text and translations are cached in memory and cleared on reload. The browser manages its translation model download and storage.

PDF rendering uses [PDF.js](https://mozilla.github.io/pdf.js/). Its bundled [license](static/vendor/pdfjs/LICENSE) and accompanying asset licenses must be retained.
