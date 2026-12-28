import {
  Controller,
  Post,
  Get,
  Delete,
  Param,
  UseInterceptors,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  Res,
  Query,
  BadRequestException,
  ForbiddenException, Body, Request, Patch } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse, ApiConsumes, ApiBody, ApiQuery } from '@nestjs/swagger';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { MediaOwner, MediaService } from './media.service';
import type { RenderProject } from './video-editor.service';
import { MediaAssetSource } from './entities/media-asset.entity';
import { StockMediaService, StockProvider } from './stock-media.service';
import { MusicLibraryService } from './music-library.service';
import { VideoEditorService } from './video-editor.service';
import { CaptionsService, Cue, Word, CaptionStyle } from './captions.service';
import { VideoAssistantService } from './video-assistant.service';
import { NotificationEmailService } from '../notifications/notification-email.service';
import { VideoTemplatesService } from './video-templates.service';
import { StockAudioService, AudioProvider, StockTrack } from './stock-audio.service';
import { AspectKey, CropAnchor } from './video-formats';
import { AuthenticatedRequest } from '@/common/interfaces';

@ApiTags('media')
@Controller('media')
// Reads (files, search, the music list) need a session only. Every upload, edit and
// delete below needs posts:write: media is made for posts, and a Viewer only reads.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class MediaController {
  constructor(private readonly mediaService: MediaService,
    private readonly stockMedia: StockMediaService,
    private readonly musicLibrary: MusicLibraryService,
    private readonly videoEditor: VideoEditorService,
    private readonly captions: CaptionsService,
    private readonly assistant: VideoAssistantService,
    private readonly notificationEmails: NotificationEmailService,
    private readonly templates: VideoTemplatesService,
    private readonly stockAudio: StockAudioService,
  ) {}

  @Get('storage')
  @ApiOperation({ summary: 'Storage used and remaining allowance for this organization' })
  async getStorageUsage(@Request() req: AuthenticatedRequest) {
    const organizationId = req.user.organizationId;
    const usedBytes = await this.mediaService.getOrganizationStorageUsedBytes(organizationId);
    // Self-hosted: unlimited unless STORAGE_LIMIT_GB caps each workspace.
    const limitGb = Number(process.env.STORAGE_LIMIT_GB) || 0;
    const limitBytes = limitGb > 0 ? limitGb * 1024 * 1024 * 1024 : -1;
    const remainingBytes = limitBytes > 0 ? Math.max(0, limitBytes - usedBytes) : -1;
    const percentage =
      limitBytes > 0 ? Math.min(100, Math.round((usedBytes / limitBytes) * 1000) / 10) : 0;

    return {
      usedBytes,
      limitGb,
      limitBytes,
      remainingBytes,
      percentage,
    };
  }

  // ---------------------------------------------------------------------------
  // Finding music
  //
  // Catalogues that actually license this use, rather than the platforms' own
  // trending audio — which no platform exposes through an API, and which cannot
  // be attached to an API upload on any of them.
  // ---------------------------------------------------------------------------

  @Get('audio/providers')
  @ApiOperation({ summary: 'Which music catalogues this server can search' })
  audioProviders() {
    return this.stockAudio.available();
  }

  @Get('audio/search')
  @ApiOperation({ summary: 'Search for a track to put behind a video' })
  @ApiQuery({ name: 'provider', required: true })
  @ApiQuery({ name: 'q', required: true })
  searchAudio(
    @Query('provider') provider: AudioProvider,
    @Query('q') query: string,
    @Query('page') page?: string,
  ) {
    return this.stockAudio.search(provider, query, Number(page) || 1);
  }

  @Post('audio/import')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: "Copy a found track into this organization's library" })
  importAudio(
    @Request() req: AuthenticatedRequest,
    @Body() body: { provider: AudioProvider; track: StockTrack },
  ) {
    if (!body?.track) throw new BadRequestException('Choose a track to import.');
    return this.stockAudio.import(body.provider, body.track, req.user.organizationId, req.user.id);
  }

  // ---------------------------------------------------------------------------
  // Templates
  //
  // A saved set of editor settings. What makes an agency's output look like one
  // agency's output rather than like whoever happened to cut it.
  // ---------------------------------------------------------------------------

  @Get('templates')
  @ApiOperation({ summary: "This organization's saved editor presets" })
  listTemplates(@Request() req: AuthenticatedRequest, @Query('clientId') clientId?: string) {
    return this.templates.list(req.user.organizationId, clientId);
  }

  @Post('templates')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Save the current editor settings as a template' })
  createTemplate(
    @Request() req: AuthenticatedRequest,
    @Body()
    body: {
      name?: string;
      clientId?: string;
      settings?: Record<string, unknown>;
      previewUrl?: string;
    },
  ) {
    return this.templates.create(req.user.organizationId, req.user.id, body);
  }

  @Post('templates/:id')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Rename a template, or replace what it holds' })
  updateTemplate(
    @Request() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: { name?: string; settings?: Record<string, unknown>; previewUrl?: string },
  ) {
    return this.templates.update(req.user.organizationId, id, body);
  }

  @Delete('templates/:id')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Delete a template' })
  deleteTemplate(@Request() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.templates.remove(req.user.organizationId, id);
  }

  // ---------------------------------------------------------------------------
  // Captions
  //
  // Two steps on purpose. Transcribing costs money and gets names, places and
  // prices wrong; burning in is permanent. Anything that went straight from
  // audio to a finished file would produce confidently wrong subtitles, at
  // scale, with no way back but a re-render.
  // ---------------------------------------------------------------------------

  @Get('captions/status')
  @ApiOperation({ summary: 'Whether this server can transcribe, and in what' })
  async captionsStatus() {
    return { available: await this.captions.available() };
  }

  @Post('captions/transcribe')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: "Transcribe a clip's speech into editable cues" })
  transcribe(@Body() body: { url: string; language?: string }) {
    if (!body?.url) throw new BadRequestException('Give the url of a clip to transcribe.');
    return this.captions.transcribe(body.url, body.language);
  }

  @Post('captions/translate')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'The same timings, in another language' })
  translateCaptions(@Body() body: { cues: Cue[]; language: string }) {
    if (!body?.language) throw new BadRequestException('Give a language to translate into.');
    return this.captions
      .translate(body.cues || [], body.language)
      .then((cues) => ({ cues }));
  }

  @Post('captions/burn')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Burn corrected captions into the picture' })
  burnCaptions(
    @Body() body: { url: string; cues: Cue[]; style?: CaptionStyle; words?: Word[] },
  ) {
    if (!body?.url) throw new BadRequestException('Give the url of a clip to caption.');
    return this.captions.burnIn(body.url, body.cues || [], body.style || {}, body.words || []);
  }

  // ---------------------------------------------------------------------------
  // Video editing
  //
  // One upload, cut to the shape each platform wants. The heavy work is ffmpeg;
  // these routes are the thin layer above it.
  // ---------------------------------------------------------------------------

  @Get('video/formats')
  @ApiOperation({ summary: 'The shapes a video can be cut to, and each platform\'s safe area' })
  videoFormats() {
    return this.videoEditor.formats();
  }

  @Post('video/variants')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Cut one video into several platform shapes' })
  renderVariants(
    @Body()
    body: {
      sourceUrl: string;
      formats: AspectKey[];
      anchor?: CropAnchor;
      start?: number;
      end?: number;
    },
  ) {
    return this.videoEditor.renderVariants({
      sourceUrl: body?.sourceUrl,
      formats: body?.formats,
      anchor: body?.anchor,
      start: body?.start,
      end: body?.end,
    });
  }

  @Post('video/trim')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Cut a video down, without re-encoding it' })
  trimVideo(@Body() body: { sourceUrl: string; start?: number; end?: number }) {
    return this.videoEditor.trim({
      sourceUrl: body?.sourceUrl,
      start: body?.start,
      end: body?.end,
    });
  }

  @Post('video/cut')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Keep only the given time ranges (transcript editing), re-encoded to MP4' })
  cutVideo(
    @Request() req: AuthenticatedRequest,
    @Body() body: { sourceUrl: string; keep?: { start: number; end: number }[]; collection?: string },
  ) {
    const collection = typeof body?.collection === 'string' ? body.collection : null;
    return this.videoEditor.cut(body?.sourceUrl, body?.keep || [], { ...this.owner(req, 'upload'), collection });
  }

  @Post('video/render')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Render a multi-track timeline project to MP4 and save it to the library' })
  renderVideo(@Request() req: AuthenticatedRequest, @Body() body: { project: RenderProject; collection?: string }) {
    const collection = typeof body?.collection === 'string' ? body.collection : 'Edited videos';
    return this.videoEditor.renderProject(body?.project, { ...this.owner(req, 'upload'), collection });
  }

  @Post('audio/enhance')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: "Reduce background noise or bring the voice forward in a clip's sound" })
  enhanceAudio(@Request() req: AuthenticatedRequest, @Body() body: { url: string; mode: 'denoise' | 'voice' }) {
    return this.videoEditor.enhanceAudio(body?.url, body?.mode, { ...this.owner(req, 'upload'), collection: 'Video projects' });
  }

  @Post('video/look')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Turn a description of a look ("warm golden hour") into colour settings' })
  colourLook(@Body() body: { prompt: string }) {
    return this.assistant.colourLook(String(body?.prompt || ''));
  }

  @Post('video/assistant')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Turn a request ("cut the first 2 seconds, make it warmer") into editor actions' })
  videoAssistant(@Body() body: { instruction: string; context?: unknown }) {
    return this.assistant.plan(String(body?.instruction || ''), body?.context);
  }

  @Post('video/assistant/report')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Tell the person what the editor AI replied and did (in-app, push and email)' })
  async videoAssistantReport(
    @Request() req: AuthenticatedRequest,
    @Body()
    body: {
      request: string;
      reply: string;
      done?: string[];
      failed?: string[];
      status?: 'done' | 'error';
      projectId?: string;
      projectName?: string;
    },
  ) {
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
    const request = String(body?.request || '').trim();
    if (!request) return { notified: false };
    // Answered first: the email must not hold up the editor.
    void this.notificationEmails.notifyAiAssistantReply({
      organizationId: req.user.organizationId,
      userId: req.user.id,
      request,
      reply: String(body?.reply || ''),
      done: strings(body?.done),
      failed: strings(body?.failed),
      status: body?.status === 'error' ? 'error' : 'done',
      projectId: typeof body?.projectId === 'string' ? body.projectId.slice(0, 100) : null,
      projectName: typeof body?.projectName === 'string' ? body.projectName.slice(0, 120) : null,
    });
    return { notified: true };
  }

  @Post('video/cover')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Take a still from the video to use as its cover' })
  coverFrame(@Body() body: { sourceUrl: string; atSeconds?: number }) {
    return this.videoEditor.coverFrame(body?.sourceUrl, Number(body?.atSeconds) || 0);
  }

  @Post('video/filmstrip')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Thumbnails along the clip, for the trim handles to sit over' })
  filmstrip(@Body() body: { sourceUrl: string; count?: number }) {
    return this.videoEditor.filmstrip(body?.sourceUrl, Number(body?.count) || 8);
  }


  @Get('stock/providers')
  @ApiOperation({ summary: 'Which stock libraries this deployment can search' })
  stockProviders() {
    return this.stockMedia.available();
  }

  @Get('stock/search')
  @ApiOperation({ summary: 'Search Unsplash or GIPHY' })
  @ApiQuery({ name: 'provider', enum: ['unsplash', 'giphy'] })
  @ApiQuery({ name: 'q' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  stockSearch(
    @Query('provider') provider: StockProvider,
    @Query('q') query: string,
    @Query('page') page?: string,
  ) {
    return this.stockMedia.search(provider, query, page ? parseInt(page, 10) : 1);
  }

  @Get('stock/uploads')
  @ApiOperation({ summary: 'List uploaded videos scoped to this company or agency client' })
  @ApiQuery({ name: 'clientId', required: false })
  @ApiQuery({ name: 'q', required: false })
  stockUploads(
    @Request() req: AuthenticatedRequest,
    @Query('clientId') clientId?: string,
    @Query('q') query?: string,
  ) {
    return this.stockMedia.listUploadedVideos({
      organizationId: req.user.organizationId,
      clientId,
      query,
    });
  }

  @Post('stock/import')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Copy a stock asset into your own media library' })
  stockImport(
    @Request() req: AuthenticatedRequest,
    @Body()
    body: { provider: StockProvider; url: string; downloadTrackingUrl?: string; description?: string },
  ) {
    return this.stockMedia.import(body, this.owner(req, 'stock'));
  }

  /**
   * Ask for a URL to upload to directly, instead of sending bytes through here.
   *
   * The path a phone should take. `POST upload` streams the whole file through
   * this process, which on a cellular connection a large video usually does not
   * survive — and when it does, the bytes are paid for twice.
   */
  @Post('upload-url')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Get a presigned URL to upload a file directly to storage' })
  @ApiResponse({ status: 201, description: 'A URL to PUT the bytes to' })
  createUploadUrl(
    @Body() body: { fileName: string; mimeType: string; sizeBytes?: number },
  ) {
    return this.mediaService.createUploadUrl(body);
  }

  /**
   * Confirm a direct upload arrived.
   *
   * This server never sees the bytes, so without this a client could take a URL,
   * never upload, and still hold a media record pointing at nothing.
   */
  @Post('confirm')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Confirm a direct upload completed and register it' })
  confirmUpload(
    @Request() req: AuthenticatedRequest,
    @Body() body: { key: string; name?: string; collection?: string },
  ) {
    const collection = typeof body?.collection === 'string' && body.collection.trim() ? body.collection.trim() : null;
    return this.mediaService.confirmUpload(body?.key, { ...this.owner(req, 'direct_upload'), collection }, body?.name);
  }

  /**
   * How the browser should upload large files: straight to storage when R2 is
   * configured, otherwise through `upload-large` (local disk, development).
   */
  @Get('upload-mode')
  @RequirePermissions('posts:write')
  uploadMode() {
    const direct = this.mediaService.supportsDirectUpload;
    return {
      direct,
      maxVideoBytes: MediaService.maxDirectVideoBytes,
      maxProxyBytes: direct ? 100 * 1024 * 1024 : MediaService.maxDirectVideoBytes,
    };
  }

  /**
   * Large files when there is no R2 to upload to directly — local development.
   * Refused when R2 is configured, so production never buffers big files here.
   */
  @Post('upload-large')
  @RequirePermissions('posts:write')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 500 * 1024 * 1024 } }))
  async uploadLarge(@Request() req: AuthenticatedRequest, @UploadedFile() file: Express.Multer.File) {
    if (this.mediaService.supportsDirectUpload) {
      throw new BadRequestException('Upload large files directly to storage (POST media/upload-url).');
    }
    if (!file) throw new BadRequestException('No file uploaded');
    const collection = typeof (req as any).body?.collection === 'string' ? (req as any).body.collection : null;
    return this.mediaService.uploadFile(file, { ...this.owner(req), collection });
  }

  /** Every file this workspace has stored, posted or not: the media library. */
  @Get('library')
  @ApiOperation({ summary: 'Files stored by this organization, newest first' })
  @ApiQuery({ name: 'limit', required: false })
  library(
    @Request() req: AuthenticatedRequest,
    @Query('limit') limit?: string,
    @Query('collection') collection?: string,
    @Query('tag') tag?: string,
    @Query('q') q?: string,
    @Query('kind') kind?: string,
  ) {
    const kinds = ['image', 'video', 'audio', 'font'] as const;
    return this.mediaService.listAssets(req.user.organizationId, limit ? parseInt(limit, 10) : 100, {
      collection: collection || undefined,
      tag: tag || undefined,
      q: q?.trim() || undefined,
      kind: (kinds as readonly string[]).includes(kind || '') ? (kind as (typeof kinds)[number]) : undefined,
    });
  }

  @Get('library/summary')
  @ApiOperation({ summary: 'Collections and tags in the media library, with counts' })
  librarySummary(@Request() req: AuthenticatedRequest) {
    return this.mediaService.librarySummary(req.user.organizationId);
  }

  @Patch('library')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Rename, move to a collection, or tag one or more files' })
  updateLibrary(
    @Request() req: AuthenticatedRequest,
    @Body() body: { ids: string[]; name?: string; collection?: string | null; tags?: string[]; addTags?: string[] },
  ) {
    if (!Array.isArray(body?.ids) || !body.ids.length) throw new BadRequestException('Give the ids of the files to change.');
    return this.mediaService.updateAssets(req.user.organizationId, body.ids.slice(0, 500), body);
  }

  @Patch('library/collections')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Rename a collection, or remove it (files become unsorted)' })
  async renameCollection(@Request() req: AuthenticatedRequest, @Body() body: { from: string; to?: string | null }) {
    if (!body?.from) throw new BadRequestException('Name the collection to change.');
    await this.mediaService.renameCollection(req.user.organizationId, body.from, body.to ?? null);
    return { success: true };
  }

  private owner(req: AuthenticatedRequest, source: MediaAssetSource = 'upload'): MediaOwner {
    return { organizationId: req.user.organizationId, userId: (req.user as any).id ?? null, source };
  }

  @Post('upload')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Upload a single file (image, video, or document)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'File uploaded successfully' })
  @UseInterceptors(FileInterceptor('file', {
    limits: {
      fileSize: 100 * 1024 * 1024, // 100MB max file size
    },
  }))
  async uploadFile(@Request() req: AuthenticatedRequest, @UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }

    console.log('[Media Controller] Upload request received');
    console.log('[Media Controller] File details:', {
      originalname: file.originalname,
      mimetype: file.mimetype,
      size: file.size,
    });

    const collection = typeof (req as any).body?.collection === 'string' ? (req as any).body.collection : null;
    const result = await this.mediaService.uploadFile(file, { ...this.owner(req), collection });

    console.log('[Media Controller] Upload successful:', result);

    return {
      success: true,
      message: 'File uploaded successfully',
      ...result,
    };
  }

  @Post('upload-multiple')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Upload multiple files' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'string',
            format: 'binary',
          },
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Files uploaded successfully' })
  @UseInterceptors(FilesInterceptor('files', 10, { // Max 10 files
    limits: {
      fileSize: 100 * 1024 * 1024, // 100MB max file size per file
    },
  }))
  async uploadMultipleFiles(@Request() req: AuthenticatedRequest, @UploadedFiles() files: Express.Multer.File[]) {
    if (!files || files.length === 0) {
      throw new BadRequestException('No files uploaded');
    }

    console.log(`[Media Controller] Multiple upload request received: ${files.length} files`);

    const results = await this.mediaService.uploadMultipleFiles(files, this.owner(req));

    return {
      success: true,
      message: `${files.length} file(s) uploaded successfully`,
      files: results,
    };
  }

  @Public()
  @Get('files/:subdir/:filename')
  @ApiOperation({ summary: 'Get/serve an uploaded file (public access)' })
  @ApiResponse({ status: 200, description: 'File returned successfully' })
  async getFile(
    @Param('subdir') subdir: string,
    @Param('filename') filename: string,
    @Res() res: Response,
  ) {
    try {
      const filePath = this.mediaService.getFilePath(subdir, filename);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      return res.sendFile(filePath);
    } catch (error) {
      throw new BadRequestException('File not found');
    }
  }

  @Get('proxy')
  @ApiOperation({ summary: 'Stream a stored file back through this origin' })
  @ApiQuery({ name: 'url', description: 'A URL this storage produced' })
  async proxy(@Query('url') url: string, @Res() res: Response) {
    if (!url) {
      throw new BadRequestException('A url query parameter is required');
    }

    // The editor works on a File, so it has to read the bytes rather than just
    // display them. R2's public domain is a different origin and answers no
    // CORS headers, so the browser can render the image in an <img> and still be
    // refused the same bytes by fetch(). This route hands them over from an
    // origin the page is already allowed to talk to.
    //
    // Only URLs our own storage produced are fetched: a bare URL parameter that
    // reaches out to anything asked of it turns this server into a probe for
    // whatever else is on its network.
    if (!this.mediaService.isOwnUrl(url)) {
      throw new BadRequestException('That URL is not stored by this app');
    }

    const upstream = await fetch(url);
    if (!upstream.ok || !upstream.body) {
      throw new BadRequestException('That file could not be read from storage');
    }

    res.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    const length = upstream.headers.get('content-length');
    if (length) {
      res.setHeader('Content-Length', length);
    }
    // Private: the response passes through Caddy, and these bytes are one
    // organisation's media rather than anything shared.
    res.setHeader('Cache-Control', 'private, max-age=300');

    res.end(Buffer.from(await upstream.arrayBuffer()));
  }

  @Delete('file')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Delete an uploaded file by the URL the upload returned' })
  @ApiResponse({ status: 200, description: 'File deleted, or not ours to delete' })
  async deleteByUrl(@Request() req: AuthenticatedRequest, @Query('url') url: string) {
    if (!url) {
      throw new BadRequestException('A url query parameter is required');
    }

    // A file on another workspace's books is not this one's to delete.
    if (!(await this.mediaService.mayDelete(req.user.organizationId, url))) {
      throw new ForbiddenException('That file belongs to another workspace.');
    }

    // A URL this storage did not produce is reported rather than deleted: it belongs to
    // someone else's origin and is not ours to remove.
    const deleted = await this.mediaService.deleteByUrl(url);

    return {
      success: true,
      deleted,
      message: deleted ? 'File deleted successfully' : 'That URL is not stored by this app',
    };
  }

  @Delete('files/:subdir/:filename')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Delete an uploaded file' })
  @ApiResponse({ status: 200, description: 'File deleted successfully' })
  async deleteFile(
    @Request() req: AuthenticatedRequest,
    @Param('subdir') subdir: string,
    @Param('filename') filename: string,
  ) {
    const key = `${subdir}/${filename}`;
    if (!(await this.mediaService.mayDeleteKey(req.user.organizationId, key))) {
      throw new ForbiddenException('That file belongs to another workspace.');
    }
    await this.mediaService.deleteByKey(key);

    return {
      success: true,
      message: 'File deleted successfully',
    };
  }

  // ---------------------------------------------------------------------------
  // Music library
  //
  // Whoever writes a post chooses the track that goes behind a generated video, so the
  // choice is theirs rather than a setting: a venue walk-through and a mehendi close-up
  // do not want the same music.
  // ---------------------------------------------------------------------------

  @Get('music')
  @ApiOperation({ summary: 'Music available for videos: the shared library and your own' })
  async listMusic(@Request() req: AuthenticatedRequest) {
    const tracks = await this.musicLibrary.available(req.user.organizationId);

    return tracks.map(track => ({
      id: track.id,
      title: track.title,
      artist: track.artist,
      url: track.url,
      mood: track.mood,
      durationSeconds: track.durationSeconds,
      // Shown next to the track, because the moment of choosing is the only moment
      // anyone will read it.
      license: track.license,
      attribution: track.attribution,
      isOwn: track.organizationId !== null,
    }));
  }

  @Post('music')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Add a track your organization owns or has licensed' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } }))
  async uploadMusic(
    @UploadedFile() file: Express.Multer.File,
    @Body() body: {
      title: string;
      license: string;
      artist?: string;
      mood?: string;
      attribution?: string;
      sourceUrl?: string;
    },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.musicLibrary.upload({
      file,
      organizationId: req.user.organizationId,
      userId: req.user.id,
      title: body.title,
      license: body.license,
      artist: body.artist,
      mood: body.mood,
      attribution: body.attribution,
      sourceUrl: body.sourceUrl,
    });
  }

  @Delete('music/:id')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Remove one of your own tracks' })
  async retireMusic(@Param('id') id: string, @Request() req: AuthenticatedRequest) {
    return this.musicLibrary.retire(id, req.user.organizationId);
  }
}
