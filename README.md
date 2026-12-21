# GST Bulk Filing Check Tool v2

Updated build with:
- Native **RapidAPI (`gst-return-status`)** & **Custom GSP/REST** backend proxy support
- **Test Backend Connection** (`/api/health`) check to catch offline server or missing `.env` keys immediately
- Exact **Effective Registration Date (`rgdt`)** separation from `lstupdt` (Last Updated)
- Portal-matched Return Period parser supporting both `"October"` + `"2026-2027"` and `"102026"` formats
- Dynamic date-aware compliance logic and mode-isolated (`live` vs `demo`) 24-hour caching
- Raw API JSON viewer inside the Inspect drawer for 1-to-1 portal verification

## Setup & Run (Live Real Data)
1. Extract this ZIP folder and open a terminal inside `gst-bulk-checker-v2`.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and paste your `RAPIDAPI_KEY` (or custom GSP credentials).
4. Start the backend server:
   ```bash
   npm start
   ```
5. Open `http://localhost:4000` in your browser (do NOT double-click `index.html` directly when using Live Mode).
6. Click **Test Backend Connection** to confirm `Connected (rapidapi)` before running your Excel file.
