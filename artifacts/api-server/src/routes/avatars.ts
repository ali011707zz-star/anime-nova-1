import fs from "fs";
import { Router, type Request, type Response } from "express";
import { resolveSafeAvatarFilePath } from "../lib/avatarStorage.js";

const router = Router();

router.get("/:filename", (req: Request, res: Response) => {
  const resolved = resolveSafeAvatarFilePath(String(req.params.filename || ""));
  if (!resolved) {
    res.status(404).end();
    return;
  }
  res.setHeader("Content-Type", resolved.contentType);
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  fs.createReadStream(resolved.filePath).pipe(res);
});

export default router;
