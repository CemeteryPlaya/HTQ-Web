import { useTranslation } from 'react-i18next';
import { useHomeSection } from '@/hooks/useHomeContent';
import { Link } from 'react-router-dom';
import { ArrowRight, Leaf, Sun, Zap } from 'lucide-react';

const panels1 = '/images/panels1.webp';

export const AboutSection = () => {
  const { t } = useTranslation();
  const home = useHomeSection('about');

  const features = [
    {
      icon: Sun,
      title: t('about.features.solar.title'),
      description: t('about.features.solar.desc'),
    },
    {
      icon: Leaf,
      title: t('about.features.green.title'),
      description: t('about.features.green.desc'),
    },
    {
      icon: Zap,
      title: t('about.features.efficiency.title'),
      description: t('about.features.efficiency.desc'),
    },
  ];

  return (
    <section id="about" className="section-padding bg-accent">
      <div className="container-custom">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 sm:gap-12 lg:gap-20 items-center">
          {/* Image */}
          {/* `min-w-0` обязателен: у grid-элемента min-width по умолчанию auto,
              поэтому он не сжимается уже своего содержимого и распирает сетку
              шире экрана — см. тот же комментарий у колонки с каруселью ниже. */}
          <div className="relative min-w-0">
            <div className="rounded-2xl overflow-hidden shadow-elevated">
              <img
                src={panels1}
                alt="Solar Panels"
                loading="lazy"
                className="w-full h-[280px] sm:h-[400px] lg:h-[500px] object-cover"
              />
            </div>
            {/* Floating Card. На мобильном ложится под картинку обычным потоком:
                поверх 280px-картинки она закрывала её почти целиком. */}
            <div className="bg-card p-4 sm:p-6 rounded-xl shadow-card max-w-xs relative sm:absolute mt-4 sm:mt-0 sm:-bottom-6 sm:left-4 lg:left-auto lg:-right-6">
              <div className="flex items-center gap-3 mb-2 sm:mb-3">
                <div className="w-10 h-10 rounded-full bg-secondary/20 flex items-center justify-center">
                  <Leaf className="text-secondary" size={20} />
                </div>
                <span className="font-display font-semibold">{t('about.eco_friendly')}</span>
              </div>
              <p className="text-muted-foreground text-sm">
                {t('about.eco_desc')}
              </p>
            </div>
          </div>

          {/* Content */}
          {/* `min-w-0` держит колонку в ширине экрана: без него grid-элемент
              растягивается до max-content вложенной карусели (3 × 82vw), из-за
              чего заголовок раскладывается в одну строку и уезжает за экран. */}
          <div className="min-w-0">
            <span className="text-secondary font-semibold text-xs sm:text-sm uppercase tracking-wider">{t('about.tag')}</span>
            <h2 className="font-display text-3xl sm:text-4xl md:text-5xl font-bold text-foreground mt-2 mb-4 sm:mb-6">
              {t('about.title')}
            </h2>
            <p className="text-muted-foreground text-base sm:text-lg leading-relaxed mb-4 sm:mb-6">
              {t('about.p1')}
            </p>
            <p className="text-muted-foreground text-base sm:text-lg leading-relaxed mb-6 sm:mb-8">
              {t('about.p2')}
            </p>

            {/* Features */}
            <div className="flex md:block overflow-x-auto snap-x snap-mandatory gap-3 scrollbar-none pb-2 md:pb-0 mb-8 space-y-0 md:space-y-4">
              {features.map((feature) => {
                const Icon = feature.icon;
                return (
                  <div key={feature.title} className="flex items-start gap-4 p-4 rounded-xl bg-card hover:shadow-soft transition-all shrink-0 w-[82vw] sm:w-[320px] md:w-auto snap-center">
                    <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                      <Icon className="text-primary" size={24} />
                    </div>
                    <div>
                      <h4 className="font-display font-semibold text-foreground">{feature.title}</h4>
                      <p className="text-muted-foreground text-sm">{feature.description}</p>
                    </div>
                  </div>
                );
              })}
            </div>

            <Link to="/contacts" className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-2 btn-primary rounded-full group">
              {t('about.learn_more')}
              <ArrowRight size={18} className="transition-transform group-hover:translate-x-1" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
};
