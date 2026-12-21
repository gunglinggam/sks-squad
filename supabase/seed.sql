-- supabase/seed.sql (seluruh data fiktif/sintetis untuk pengujian & demo)

INSERT INTO profiles (id, email, full_name, role, wallet_code, saving_goal_label, saving_goal_points)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'warga.demo@sirkulapay.id', 'Budi Santoso (Demo)', 'WARGA', 'SP-WRG-001', 'Paket Sembako Hemat', 5000),
  ('22222222-2222-2222-2222-222222222222', 'admin.demo@sirkulapay.id', 'Siti Rahma (Pengurus)', 'ADMIN_BUMDES', 'SP-ADM-001', 'Target Kas BUMDes', 100000)
ON CONFLICT (id) DO NOTHING;

INSERT INTO plastic_rates (code, label, points_per_unit, points_per_kg)
VALUES
  ('HDPE', 'Botol HDPE (Kode 2: sampo, deterjen, jerigen susu)', 68, 450),
  ('PET',  'Botol PET/PETE (Kode 1: botol air mineral bening)', 35, 350),
  ('LDPE', 'Plastik LDPE (Kode 4: botol lentur/kemasan fleksibel)', 22, 280)
ON CONFLICT (code) DO NOTHING;

INSERT INTO bumdes_products (id, name, category, point_price, stock_available, stock_reserved)
VALUES
  ('33333333-0000-0000-0000-000000000001', 'Beras Medium 2 kg', 'Sembako', 2800, 25, 0),
  ('33333333-0000-0000-0000-000000000002', 'Minyak Goreng 1 L', 'Sembako', 1900, 18, 0),
  ('33333333-0000-0000-0000-000000000003', 'Gula Pasir 1 kg', 'Sembako', 1700, 30, 0),
  ('33333333-0000-0000-0000-000000000004', 'Telur Ayam 0,5 kg', 'Sembako', 1500, 14, 0),
  ('33333333-0000-0000-0000-000000000005', 'Sabun Cuci Piring 750 ml', 'Rumah Tangga', 1200, 22, 0),
  ('33333333-0000-0000-0000-000000000006', 'Paket Sembako Hemat (Beras+Minyak+Gula)', 'Paket Tabungan', 5000, 10, 0)
ON CONFLICT (id) DO NOTHING;

INSERT INTO collectors (id, name, min_pickup_kg, shipping_cost, price_per_kg)
VALUES
  ('44444444-0000-0000-0000-000000000001', 'CV Daur Bersih Nusantara', 5.00, 10000, '{"HDPE": 4800, "PET": 3800, "LDPE": 3000}'::jsonb),
  ('44444444-0000-0000-0000-000000000002', 'Bank Induk Hijau Lestari', 2.00, 5000,  '{"HDPE": 4400, "PET": 3400, "LDPE": 2700}'::jsonb),
  ('44444444-0000-0000-0000-000000000003', 'UD Plastik Maju Jaya',      10.00, 0,    '{"HDPE": 4600, "PET": 3600, "LDPE": 2900}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO deposits (id, user_id, image_url, image_hash, user_note, detected_type, estimated_qty, estimated_weight_kg, ai_confidence, anomaly_flag, anomaly_reason, awarded_points, status, reviewed_by, review_note, created_at, reviewed_at)
VALUES
  ('55555555-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '/samples/hdpe-clear.jpg', 'hash-demo-hdpe-01', 'Botol deterjen bersih', 'HDPE', 20, 3.00, 0.940, false, NULL, 1350, 'APPROVED', '22222222-2222-2222-2222-222222222222', 'Sesuai kondisi fisik', now() - interval '7 days', now() - interval '7 days'),
  ('55555555-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '/samples/hdpe-clear.jpg', 'hash-demo-hdpe-02', 'Jerigen & botol sampo', 'HDPE', 24, 3.50, 0.915, false, NULL, 1575, 'APPROVED', '22222222-2222-2222-2222-222222222222', 'Berat sesuai timbangan', now() - interval '5 days', now() - interval '5 days'),
  ('55555555-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', '/samples/pet-clear.jpg',  'hash-demo-pet-01',  'Botol mineral bening',  'PET',  42, 4.20, 0.960, false, NULL, 1470, 'APPROVED', '22222222-2222-2222-2222-222222222222', 'Bersih tanpa tutup', now() - interval '3 days', now() - interval '3 days'),
  ('55555555-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', '/samples/ldpe-clear.jpg', 'hash-demo-ldpe-01', 'Kemasan botol lentur',  'LDPE', 25, 2.00, 0.880, false, NULL, 560,  'APPROVED', '22222222-2222-2222-2222-222222222222', 'Terverifikasi', now() - interval '2 days', now() - interval '2 days'),
  ('55555555-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', '/samples/blurry-demo.jpg','hash-demo-blur-01', 'Foto di ruang redup',   'HDPE', 5,  0.80, 0.580, true,  'Skor keyakinan AI rendah (0.58 < 0.75), perlu pemeriksaan manual pengurus.', 360, 'PENDING_REVIEW', NULL, NULL, now() - interval '4 hours', NULL)
ON CONFLICT (id) DO NOTHING;

-- Total saldo Budi = 4.955 poin (99% dari target Paket Sembako 5.000 poin)
INSERT INTO point_ledger (id, user_id, delta, tx_type, ref_table, ref_id, note, created_at)
VALUES
  ('66666666-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 1350, 'DEPOSIT_CREDIT', 'deposits', '55555555-0000-0000-0000-000000000001', 'Setoran HDPE 3,00 kg disetujui', now() - interval '7 days'),
  ('66666666-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 1575, 'DEPOSIT_CREDIT', 'deposits', '55555555-0000-0000-0000-000000000002', 'Setoran HDPE 3,50 kg disetujui', now() - interval '5 days'),
  ('66666666-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 1470, 'DEPOSIT_CREDIT', 'deposits', '55555555-0000-0000-0000-000000000003', 'Setoran PET 4,20 kg disetujui',  now() - interval '3 days'),
  ('66666666-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 560,  'DEPOSIT_CREDIT', 'deposits', '55555555-0000-0000-0000-000000000004', 'Setoran LDPE 2,00 kg disetujui', now() - interval '2 days')
ON CONFLICT (id) DO NOTHING;