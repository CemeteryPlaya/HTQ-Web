import React from 'react';
import { useTranslation } from 'react-i18next';
import { BackToProfile } from '@/components/BackToProfile';
import { Header } from '@/components/Header';
import { CalendarWidget } from '@/components/calendar/CalendarWidget';

const Calendar = () => {
    const { t } = useTranslation();

    return (
        <div className="min-h-screen bg-page flex flex-col">
            <Header />
            <main className="flex-1 container mx-auto py-8 px-4 max-w-7xl animate-in fade-in duration-700">
                <BackToProfile />

                <div className="mb-6">
                    <h1 className="page-title">
                        {t('hr.calendar.title')}
                    </h1>
                    <p className="page-subtitle">
                        {t('hr.calendar.subtitle')}
                    </p>
                </div>

                <CalendarWidget />
            </main>
        </div>
    );
};

export default Calendar;
