CREATE POLICY "Users read own prototype files" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'prototypes' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "Users upload own prototype files" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'prototypes' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "Users update own prototype files" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'prototypes' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "Users delete own prototype files" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'prototypes' AND (storage.foldername(name))[1] = auth.uid()::text);