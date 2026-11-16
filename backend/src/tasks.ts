import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthGuard, UserId } from './auth';
import { Task, User } from './entities';
import { CalendarError, GoogleService } from './google';

@Controller('tasks')
@UseGuards(AuthGuard)
export class TasksController {
  constructor(@InjectRepository(Task) private tasks: Repository<Task>, private google: GoogleService) {}

  /** Úlohy prihláseného používateľa */
  @Get()
  list(@UserId() userId: string) {
    return this.tasks.find({ where: { user: { id: userId } }, order: { dueAt: 'ASC', createdAt: 'DESC' } });
  }

  /** Nová úloha; ak má termín a Google je prepojený, zapíše sa aj do kalendára */
  @Post()
  async create(@UserId() userId: string, @Body() body: { title?: string; description?: string; dueAt?: string }) {
    const title = body.title?.trim();
    if (!title) throw new BadRequestException('Zadajte názov úlohy');

    const task = await this.tasks.save({
      user: { id: userId } as User,
      title,
      description: body.description?.trim() ?? '',
      dueAt: body.dueAt ? new Date(body.dueAt) : null,
    } as Task);

    return this.writeToCalendar(userId, task);
  }

  /**
   * Opakovaný zápis úlohy do kalendára (napr. po výpadku kalendárovej služby, S.25).
   * Úloha musí patriť prihlásenému používateľovi; už zapísaná úloha sa druhýkrát nezapíše.
   */
  @Post(':id/calendar')
  async resend(@UserId() userId: string, @Param('id', ParseUUIDPipe) id: string) {
    const task = await this.tasks.findOneBy({ id, user: { id: userId } });
    if (!task) throw new NotFoundException('Úloha neexistuje');
    if (!task.dueAt) throw new BadRequestException('Úloha nemá termín, do kalendára sa nezapisuje');
    if (task.googleEventId) return { ...task, calendarError: null };
    if (!(await this.google.isConnected(userId))) throw new BadRequestException('Najprv prepojte kalendár');
    return this.writeToCalendar(userId, task);
  }

  /** Spolupráca M3 -> M6: úloha je už uložená; výsledok zápisu do kalendára sa vráti oddelene (calendarError) */
  private async writeToCalendar(userId: string, task: Task) {
    let calendarError: string | null = null;
    try {
      task.googleEventId = await this.google.createEvent(userId, task);
      if (task.googleEventId) await this.tasks.save(task);
    } catch (e) {
      if (!(e instanceof CalendarError)) console.error('Zápis do kalendára zlyhal:', e);
      calendarError = e instanceof CalendarError ? e.message : 'zápis do kalendára zlyhal'; // úloha ostane uložená
    }
    const { user, ...result } = task;
    return { ...result, calendarError };
  }

  /** Zmaže úlohu (aj jej udalosť v Google kalendári) */
  @Delete(':id')
  async remove(@UserId() userId: string, @Param('id', ParseUUIDPipe) id: string) {
    const task = await this.tasks.findOneBy({ id, user: { id: userId } });
    if (!task) throw new NotFoundException('Úloha neexistuje');
    if (task.googleEventId) await this.google.deleteEvent(userId, task.googleEventId).catch(() => null);
    await this.tasks.delete(id);
    return { deleted: true };
  }
}
