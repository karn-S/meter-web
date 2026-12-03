# VectorViewer

Static, offline web tool (no build, no dependencies, data never leaves the browser): import a PQCAL_EX load-profile file (`.xlsx` / `.csv` from the `HESStorge_changeformat` converter), inspect the vector diagram of a 3P3W 2-element meter, detect Y-open (U1–U3 ≈ 180°) rows, correct the voltage vectors, and recompute kW / kVAR / kWh before vs after.

เครื่องมือเว็บแบบ static (ไม่ต้องติดตั้ง ข้อมูลไม่ออกจากเบราว์เซอร์): นำเข้าไฟล์ PQCAL_EX (`.xlsx` / `.csv`) ดู vector, ตรวจแรงดันผิดปกติ (VT เฟส Y ขาด), แก้ vector แล้วคำนวณ kW / kVAR / kWh ใหม่

Open `index.html`. Files: `index.html`, `viewer.css`, `app.js` (UI), `engine.js` (calculation), `xlsx-reader.js` (dependency-free `.xlsx` / `.csv` reader).

Source of truth, tests, formulas and validation notes live in the main repository `karn-S/meter` under `VectorViewer/` (see its `README.md`). This folder is a published copy of the runnable files only.
