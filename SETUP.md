# Kantor Rio.Els_AI

## Fitur yang disiapkan

- Beranda menampilkan scene kantor 3D satu lantai beserta nama dan status karyawan aktif. Ruang kerja terbuka memakai kelompok meja empat orang, menyediakan sedikitnya 32 kursi untuk tim hingga 32 orang, lalu memanjang otomatis setiap kali perlu satu baris kelompok baru. Denah juga menampilkan ruang CEO, Finance, HRD, arsip, lounge, dan area kopi.
- Logo mahkota ER memakai latar biru muda. Berkas `brand-logo-source.jpeg` harus diunggah berdampingan dengan `ruang3d.html` dan `app.js` agar logo muncul pada website dan scene 3D.
- Logo, nama kantor, dan wallpaper dapat diubah dari **Pengaturan kantor**.
- Login web memakai email dan kata sandi. Pemulihan kata sandi menggunakan email Supabase.
- Menu **Email masuk** menampilkan inbox Gmail dengan izin baca saja. Hubungkan Google OAuth Client ID setelah Gmail API diaktifkan di Google Cloud; asal JavaScript yang diizinkan harus sama dengan domain situs.
- Menu **Tim & HRD** menyimpan job desk dan pilihan tool per karyawan.
- Pilihan tool adalah Claude AI, OpenAI API, dan ChatGPT melalui OpenAI API. Pilihan ChatGPT memakai `OPENAI_API_KEY`; langganan ChatGPT saja tidak menyediakan akses API.
- Canva tersedia di menu **Platform & unduhan** sebagai tool desain, dengan tautan resmi yang dapat dibuka atau disalin. Canva tidak dijalankan sebagai model AI karyawan.
- **Platform & unduhan** menyediakan sepuluh baris link awal yang dapat diisi dengan copy-paste dan disalin kembali dari menu tersebut. Ini menyimpan tautan; sinkronisasi marketplace tetap memerlukan integrasi API resmi masing-masing platform.
- Tidak ada menu **Kantor** terpisah; scene tetap tampil langsung di beranda.

## Langkah sebelum perubahan dipakai di situs

1. Pastikan akun Supabase yang terhubung memiliki proyek `hmqeukhqwuujrkwnhxdp`.
2. Terapkan kedua migrasi secara berurutan dari folder `supabase/migrations/`: `202611170001_job_descriptions_and_manager_access.sql`, lalu `202611180001_allow_chatgpt_employee_tool.sql`.
3. Deploy ulang fungsi `employee-chat` dan deploy fungsi `manage-company-access`.
4. Atur secrets Supabase Functions: `APP_ORIGIN`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `ANTHROPIC_API_KEY`, dan `ANTHROPIC_MODEL`. Gunakan key server-side; jangan memasukkannya ke berkas web.
5. Untuk Gmail, aktifkan Gmail API di Google Cloud Console, buat OAuth Client ID tipe Web, tambahkan domain situs di **Authorized JavaScript origins**, lalu tempel Client ID pada menu **Email masuk**. Akses inbox hanya memakai scope `gmail.readonly`.
6. Pastikan URL situs tercantum di **Supabase Auth → URL Configuration → Redirect URLs** agar tautan reset kembali ke web.
7. Terbitkan isi folder ini ke Cloudflare Pages.

## Lynk catalog lookup

- Set `LYNK_API_KEY` as an encrypted Secret in the Cloudflare Pages production environment. The Pages Worker uses it only for `GET https://api.lynk.id/v1/blocks` after verifying the signed-in user's Supabase session and active owner/manager membership.
- The Jessy chat function requests the catalog server-to-server. The key and Lynk authorization header are never sent to the browser or AI provider.
- Lynk Open API lists visible, published blocks in this seller's own store. It does not search the global affiliate catalog or add affiliate blocks.
- Jessy's affiliate catalog search and add flow uses Cloudflare Browser Run with a separate logged-in Lynk browser session. Set `BROWSER_RUN_API_TOKEN` as an encrypted Cloudflare Pages production Secret; grant the token only the account-level `Browser Run - Edit` permission for the target Cloudflare account. Never put the token in `app.js`, prompts, or a committed `.env` file.
- In the web app, use **Hubungkan Lynk** to create the remote browser session, then log in to Lynk in its new tab once. Jessy reuses that session for affiliate search and authorized product additions. Browser sessions expire after 20 minutes idle; reconnect if Lynk asks for a new session.
- Set `LYNK_BROWSER_WORKER_URL` in Supabase Edge Function secrets when the Pages Worker is served from a custom domain. Leave it unset to use the default `https://kantor-rio-els-ai.pages.dev` Worker URL.
- Cloudflare Pages applies secret changes on the next deployment. Deploy this repository and the `employee-chat` Supabase Edge Function after the Worker and chat changes are reviewed. Verify search and one product addition using a product already authorized for the store.

## Instagram and TikTok read-only statistics

- Apply `supabase/migrations/202612120001_social_readonly_integrations.sql` and deploy the `social-integrations` and updated `employee-chat` Supabase Edge Functions.
- Add these Supabase Edge Function secrets: `META_APP_ID`, `META_APP_SECRET`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, and `SOCIAL_TOKEN_ENCRYPTION_KEY`. Generate the encryption key with `openssl rand -base64 32`; never commit it or send it in chat. Optionally set `META_GRAPH_API_VERSION` to a Graph API version supported by the Meta app.
- Set `APP_ORIGIN` to the exact production site origin. Add the OAuth callback `https://hmqeukhqwuujrkwnhxdp.supabase.co/functions/v1/social-integrations?action=callback&provider=instagram` to the Meta app and the same callback URL with `provider=tiktok` to the TikTok app.
- In the Meta app, enable Facebook Login and request `pages_show_list`, `instagram_basic`, and `instagram_manage_insights`. The Instagram Professional account must be linked to a Facebook Page that the authorizing user can manage. Meta app review/advanced access may be required.
- In the TikTok app, enable Login Kit and the Display API with `user.info.basic` and `video.list`. TikTok app review/approval may be required. This integration reads public per-video counts for up to 20 recent videos, not full TikTok Business analytics.
- Connect accounts from **Platform & unduhan**. The account owner authorizes OAuth; active office owners/managers can then ask AI employees for statistics. Tokens are AES-GCM encrypted before database storage and never returned to the browser. OAuth permissions are read-only; posting and account changes are not implemented.


## Login email and password

- Website login uses email and password so normal sign-ins do not send an email each time. Existing accounts need one password reset if their password is unknown.
- Supabase built-in email is limited to 2 messages per hour for the entire project. Configure a custom SMTP sender before resetting passwords or inviting more members, then set the Auth email rate limit to a value your email provider supports. Do not disable email confirmation to bypass the limit.
- In Supabase **Authentication → SMTP Settings**, configure sender address, SMTP host, port, username, and password. Keep SMTP credentials in Supabase, not in this repository.
- In **Authentication → URL Configuration**, set the production Site URL and add the production URL plus the active Cloudflare Pages preview under Redirect URLs. Replace the preview entry with the owned `.com` domain after it is connected.

## Remaining external setup

- Apply both migrations in order and deploy `employee-chat` and `manage-company-access`.
- Set the listed AI provider secrets in Supabase Edge Function secrets.
- Gmail requires a Google OAuth Client ID and the Gmail API enabled in Google Cloud; it cannot use the Brevo SMTP key.
- Connect the owned `.com` domain to Cloudflare Pages. The preview address is not the final company address.
- Marketplace entries are links with copy/paste support. Automatic shop/account connections require a separate official API/OAuth integration and credentials for each platform.
