import { IsEnum } from 'class-validator';
import { ReviewRating } from '../../generated/prisma/enums.js';

export class ReviewFlashcardDto {
  @IsEnum(ReviewRating)
  rating: ReviewRating;
}
