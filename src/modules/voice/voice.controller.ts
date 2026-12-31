import type { Request, Response } from 'express';

import { getBody } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  ExecuteVoiceInput,
  InterpretVoiceInput,
  SpeakVoiceInput,
} from './voice.schema';
import { voiceService } from './voice.service';

export const voiceController = {
  async capabilities(req: Request, res: Response) {
    const data = await voiceService.getCapabilities(req.auth!.shopId);
    sendSuccess(res, data);
  },

  async interpret(req: Request, res: Response) {
    const input = getBody<InterpretVoiceInput>(res);
    const data = await voiceService.interpretCommand(
      req.auth!.shopId,
      req.auth!.userId,
      req.auth!.role,
      input
    );
    sendSuccess(res, data);
  },

  async speak(req: Request, res: Response) {
    const input = getBody<SpeakVoiceInput>(res);
    const data = await voiceService.speakReply(req.auth!.shopId, input);
    sendSuccess(res, data);
  },

  async execute(req: Request, res: Response) {
    const input = getBody<ExecuteVoiceInput>(res);
    const data = await voiceService.executeAction(
      req.auth!.shopId,
      req.auth!.userId,
      req.auth!.role,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },
};
