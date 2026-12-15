import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ApplicantAuthGuard } from './applicant-auth.guard';
import { EmailService } from './email.service';
import { AdmissionsController } from './admissions.controller';
import { AdmissionsService } from './admissions.service';
import { StudentsController } from './students.controller';
import { StudentsService } from './students.service';
import { RegistrationController } from './registration.controller';
import { RegistrationService } from './registration.service';
import { GradingController } from './grading.controller';
import { GradingService } from './grading.service';
import { AnnouncementsController } from './announcements.controller';
import { AnnouncementsService } from './announcements.service';
import { CalendarController } from './calendar.controller';
import { CalendarService } from './calendar.service';
import { FinanceController } from './finance.controller';
import { FinanceService } from './finance.service';
import { DefermentsController } from './deferments.controller';
import { DefermentsService } from './deferments.service';
import { CounsellingController } from './counselling.controller';
import { CounsellingService } from './counselling.service';
import { LibraryController } from './library.controller';
import { LibraryService } from './library.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';
import { OfficeHoursController } from './office-hours.controller';
import { OfficeHoursService } from './office-hours.service';
import { ResearchController } from './research.controller';
import { ResearchService } from './research.service';
import { AuditLogInterceptor } from './audit-log.interceptor';
import { PasswordResetService } from './password-reset.service';

@Module({
  imports: [JwtModule.registerAsync({ global: true, inject: [ConfigService], useFactory: (config: ConfigService) => ({ secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'), signOptions: { expiresIn: '15m' } }) })],
  controllers: [AuthController, AdmissionsController, StudentsController, RegistrationController, GradingController, AnnouncementsController, CalendarController, FinanceController, DefermentsController, CounsellingController, LibraryController, ReportsController, AttendanceController, OfficeHoursController, ResearchController],
  providers: [AuthService, JwtAuthGuard, ApplicantAuthGuard, EmailService, PasswordResetService, AdmissionsService, StudentsService, RegistrationService, GradingService, AnnouncementsService, CalendarService, FinanceService, DefermentsService, CounsellingService, LibraryService, ReportsService, AttendanceService, OfficeHoursService, ResearchService, { provide: APP_INTERCEPTOR, useClass: AuditLogInterceptor }],
  exports: [AuthService],
})
export class AuthModule {}
