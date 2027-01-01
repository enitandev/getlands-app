import { createClient } from '@supabase/supabase-js';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10MB

export async function saveChatAttachment(
  conversationId: string,
  file: File
): Promise<{ url?: string; name?: string; type?: string; error?: string }> {
  if (!file || file.size === 0) {
    return { error: 'Empty file' };
  }

  if (file.size > MAX_ATTACHMENT_BYTES) {
    return { error: 'Attachment must be under 10MB' };
  }

  const mime = file.type || 'application/octet-stream';
  const isAllowed =
    mime.startsWith('image/') ||
    mime === 'application/pdf';

  if (!isAllowed) {
    return { error: 'Only images (PNG, JPG, WebP) and PDF files are supported.' };
  }

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { error: 'File storage is not configured on this server.' };
  }

  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    const safeName = file.name
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 80);
    const storagePath = `chat-attachments/${conversationId}/${Date.now()}-${safeName}`;
    const bytes = await file.arrayBuffer();

    const { error: uploadErr } = await supabase.storage
      .from('getlands')
      .upload(storagePath, Buffer.from(bytes), {
        contentType: mime,
        upsert: false
      });

    if (uploadErr) {
      console.error('[ChatStorage] Supabase upload error:', uploadErr);
      return { error: 'Failed to upload attachment. Please try again.' };
    }

    const { data } = supabase.storage
      .from('getlands')
      .getPublicUrl(storagePath);

    return {
      url: data.publicUrl,
      name: file.name,
      type: mime
    };
  } catch (err: any) {
    console.error('[ChatStorage] Unexpected upload error:', err);
    return { error: err?.message || 'Attachment upload failed' };
  }
}
