import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'node:fs';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthController, AuthGuard } from './auth';
import { GoogleAccount, Task, User } from './entities';
import { GoogleController, GoogleService } from './google';
import { TasksController } from './tasks';

const entities = [User, Task, GoogleAccount];

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/ulohy',
      entities,
      synchronize: true, // prototyp: tabuľky sa vytvoria automaticky podľa entít
    }),
    TypeOrmModule.forFeature(entities),
    JwtModule.register({ global: true, secret: process.env.JWT_SECRET ?? 'tajny-kluc-prototypu', signOptions: { expiresIn: '7d' } }),
  ],
  controllers: [AuthController, TasksController, GoogleController],
  providers: [AuthGuard, GoogleService],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.setGlobalPrefix('api');
  // Nasadenie mimo PC: backend posiela aj zostavený frontend (priečinok public), takže stačí jedna webová služba
  const web = process.env.STATIC_DIR ?? 'public';
  if (existsSync(web)) app.useStaticAssets(web);
  await app.listen(Number(process.env.PORT ?? 3000));
  console.log('Backend beží na http://localhost:3000/api');
}
bootstrap();
