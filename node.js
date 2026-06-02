const express = require('express');
const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors({ origin: '*' })); // Restrict to your domain in production
app.use(express.json());

const s3 = new S3Client({
  region: process.env.AWS_REGION || 'us-east-1',
  credentials: {
    accessKeyId:     process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

const BUCKET = process.env.S3_BUCKET || 'my-file-storage0001';

// ── GET /presign-upload?filename=foo.png&contentType=image/png ──
// Returns a pre-signed PUT URL valid for 5 minutes
app.get('/presign-upload', async (req, res) => {
  const { filename, contentType } = req.query;
  if (!filename || !contentType) {
    return res.status(400).json({ error: 'filename and contentType are required' });
  }

  const key = `uploads/${Date.now()}_${filename.replace(/\s+/g, '_')}`;

  try {
    const command = new PutObjectCommand({
      Bucket:      BUCKET,
      Key:         key,
      ContentType: contentType,
    });
    const url = await getSignedUrl(s3, command, { expiresIn: 300 }); // 5 min

    res.json({
      uploadUrl: url,
      key,
      fileUrl: `https://${BUCKET}.s3.${process.env.AWS_REGION || 'us-east-1'}.amazonaws.com/${key}`,
    });
  } catch (err) {
    console.error('Presign error:', err);
    res.status(500).json({ error: 'Could not generate upload URL' });
  }
});

// ── DELETE /delete?key=uploads/... ──
app.delete('/delete', async (req, res) => {
  const { key } = req.query;
  if (!key) return res.status(400).json({ error: 'key is required' });

  try {
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
    res.json({ success: true });
  } catch (err) {
    console.error('Delete error:', err);
    res.status(500).json({ error: 'Could not delete file' });
  }
});

// ── Health check ──
app.get('/health', (_, res) => res.json({ status: 'ok', bucket: BUCKET }));

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`✅ NimbusVault backend running on http://localhost:${PORT}`);
  console.log(`   Bucket: ${BUCKET}`);
});